/*
Copyright 2026 Seventwos.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { S2DL_APPROVED_KEY_ID, type S2dlMode } from "@seventwos/seventwos-canvas/theme";

export const CONFIG_KEY = "org.seventwos.workspace.viz";

export interface VizModuleConfig {
    theme_url: string;
    mode: S2dlMode;
    trusted_keys: {
        [S2DL_APPROVED_KEY_ID]: string;
    };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPrivateIpv4(hostname: string): boolean {
    const octets = hostname.split(".").map(Number);
    if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
        return false;
    }
    const [a, b] = octets;
    return (
        a === 0 ||
        a === 10 ||
        a === 127 ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168)
    );
}

function isPrivateThemeHost(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/\.$/, "");
    if (host === "localhost" || host.endsWith(".localhost") || isPrivateIpv4(host)) return true;
    if (!host.startsWith("[") || !host.endsWith("]")) return false;

    const address = host.slice(1, -1);
    const [head, tail] = address.split("::");
    const left = head ? head.split(":") : [];
    const right = tail ? tail.split(":") : [];
    if (left.length + right.length > 8 || (!address.includes("::") && left.length + right.length !== 8)) return true;
    const groups = [...left, ...Array(8 - left.length - right.length).fill("0"), ...right].map((part) =>
        Number.parseInt(part || "0", 16),
    );
    if (groups.length !== 8 || groups.some((part) => !Number.isInteger(part) || part < 0 || part > 0xffff)) {
        return true;
    }
    if (groups.every((part) => part === 0) || (groups.slice(0, 7).every((part) => part === 0) && groups[7] === 1)) {
        return true;
    }
    if ((groups[0] & 0xffc0) === 0xfe80 || (groups[0] & 0xfe00) === 0xfc00) return true;
    if (groups.slice(0, 5).every((part) => part === 0) && groups[5] === 0xffff) {
        const mapped = `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`;
        return isPrivateIpv4(mapped);
    }
    return false;
}

export function parseVizThemeUrl(value: unknown): string {
    let url: URL;
    try {
        url = new URL(value as string);
    } catch {
        throw new TypeError("Viz theme_url must be an absolute HTTP(S) URL");
    }
    if (url.protocol !== "https:" || isPrivateThemeHost(url.hostname)) {
        throw new TypeError("Viz theme_url must use HTTPS and a public host");
    }
    return url.href;
}

export function parseVizConfig(value: unknown): VizModuleConfig {
    if (!isRecord(value) || Object.keys(value).sort().join(",") !== "mode,theme_url,trusted_keys") {
        throw new TypeError("Viz configuration fields do not match the v0.3 contract");
    }
    const themeUrl = parseVizThemeUrl(value.theme_url);
    if (
        (value.mode !== "light" && value.mode !== "dark") ||
        !isRecord(value.trusted_keys) ||
        Object.keys(value.trusted_keys).length !== 1 ||
        typeof value.trusted_keys[S2DL_APPROVED_KEY_ID] !== "string" ||
        value.trusted_keys[S2DL_APPROVED_KEY_ID].length === 0
    ) {
        throw new TypeError("Viz configuration does not contain the approved S2DL trust key and mode");
    }
    return { ...value, theme_url: themeUrl } as unknown as VizModuleConfig;
}

declare module "@element-hq/element-web-module-api" {
    export interface Config {
        [CONFIG_KEY]?: VizModuleConfig;
    }
}
