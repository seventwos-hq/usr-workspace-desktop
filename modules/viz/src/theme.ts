/*
Copyright 2026 Seventwos.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import type { Api } from "@element-hq/element-web-module-api";
import {
    NEUTRAL_THEME_VARIABLES,
    S2DL_MAX_ENVELOPE_BYTES,
    S2dlThemeConsumer,
    applyNeutralS2dlTheme,
    type S2dlThemeCache,
    type S2dlThemeResult,
} from "@seventwos/seventwos-canvas/theme";

import { CONFIG_KEY, parseVizConfig, parseVizThemeUrl, type VizModuleConfig } from "./config";

type ModuleApi = Pick<Api, "config" | "rootNode">;

interface VizStatus {
    host: HTMLElement;
    message: HTMLElement;
    moduleStyle: HTMLStyleElement;
}

export type VizModuleStatusCode = "config-invalid" | "source-http-error" | "source-fetch-error" | "verifying";

function getCache(): S2dlThemeCache | undefined {
    try {
        return window.localStorage;
    } catch {
        return undefined;
    }
}

function createStatus(api: ModuleApi): VizStatus {
    const host = document.createElement("section");
    host.dataset.testid = "s2dl-viz";
    host.setAttribute("aria-label", "S2DL visualization theme status");
    const moduleStyle = document.createElement("style");
    const body = document.createElement("div");
    body.dataset.role = "body";
    const heading = document.createElement("h2");
    heading.textContent = "Visualization theme";
    const message = document.createElement("p");
    message.setAttribute("role", "status");
    message.setAttribute("aria-live", "polite");
    body.append(heading, message);
    host.append(moduleStyle, body);
    api.rootNode.before(host);
    return { host, message, moduleStyle };
}

function syncModuleVariables(status: VizStatus): void {
    const declarations = Object.entries(NEUTRAL_THEME_VARIABLES)
        .map(([name, fallback]) => {
            const value = status.host.style.getPropertyValue(name);
            return `${name}:${!value || /[;{}]/.test(value) ? fallback : value}`;
        })
        .join(";");
    status.moduleStyle.textContent = `.seventwos-viz{${declarations}}`;
}

function setFallback(status: VizStatus, code: VizModuleStatusCode, detail: string): void {
    applyNeutralS2dlTheme(status.host);
    status.host.dataset.s2dlThemeError = code;
    status.message.textContent = `S2DL theme unavailable: ${code} (${detail}). Neutral theme active.`;
    syncModuleVariables(status);
}

function setVerifying(status: VizStatus): void {
    applyNeutralS2dlTheme(status.host);
    delete status.host.dataset.s2dlThemeError;
    status.host.dataset.s2dlThemeStatus = "verifying";
    status.message.textContent = "Verifying signed S2DL theme. Neutral theme active.";
    syncModuleVariables(status);
}

function renderResult(status: VizStatus, result: S2dlThemeResult): void {
    if (!result.ok) {
        status.message.textContent = `S2DL theme unavailable: ${result.code} (${result.message}). Neutral theme active.`;
        syncModuleVariables(status);
        return;
    }
    delete status.host.dataset.s2dlThemeError;
    const cacheWarning = result.warnings.includes("cache-write-failed") ? " Cache unavailable." : "";
    status.message.textContent =
        result.status === "restored"
            ? `Signed S2DL ${result.mode} theme restored.${cacheWarning}`
            : `Signed S2DL ${result.mode} theme active.${cacheWarning}`;
    syncModuleVariables(status);
}

function combineChunks(chunks: Uint8Array[], length: number): Uint8Array {
    const combined = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return combined;
}

export async function readEnvelope(response: Response): Promise<Uint8Array> {
    if (!response.body) return new Uint8Array();
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        const remaining = Math.max(0, S2DL_MAX_ENVELOPE_BYTES + 1 - length);
        if (remaining > 0) chunks.push(value.subarray(0, remaining));
        length += value.byteLength;
        if (length > S2DL_MAX_ENVELOPE_BYTES) {
            await reader.cancel();
            return combineChunks(chunks, S2DL_MAX_ENVELOPE_BYTES + 1);
        }
    }
    return combineChunks(chunks, length);
}

async function consumeConfig(status: VizStatus, config: VizModuleConfig): Promise<void> {
    setVerifying(status);
    let response: Response;
    try {
        response = await fetch(parseVizThemeUrl(config.theme_url), {
            cache: "no-store",
            credentials: "omit",
            redirect: "error",
            signal: AbortSignal.timeout(5000),
        });
    } catch {
        setFallback(status, "source-fetch-error", "the signed source could not be read");
        return;
    }
    if (!response.ok) {
        setFallback(status, "source-http-error", `HTTP ${response.status}`);
        return;
    }

    const consumer = new S2dlThemeConsumer({ cache: getCache() });
    let source: Uint8Array;
    try {
        source = await readEnvelope(response);
    } catch {
        setFallback(status, "source-fetch-error", "the signed response could not be read");
        return;
    }
    const result = await consumer.apply(status.host, source, {
        trustedKeys: config.trusted_keys,
        expectedMode: config.mode,
    });
    renderResult(status, result);
}

export async function loadS2dlTheme(api: ModuleApi): Promise<void> {
    const rawConfig = api.config.get(CONFIG_KEY);
    if (!rawConfig) return;

    const status = createStatus(api);
    setVerifying(status);
    let config: VizModuleConfig;
    try {
        config = parseVizConfig(rawConfig);
    } catch (error) {
        setFallback(status, "config-invalid", error instanceof Error ? error.message : "invalid configuration");
        return;
    }
    await consumeConfig(status, config);
}
