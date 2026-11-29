/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { decodePayloadBytes, parseEnvelope, parseTheme, STOCK_THEME, type ThemeV1 } from "./theme-schema.js";

export const THEME_PUBLIC_KEY_DER = "MCowBQYDK2VwAyEAfxr/Rin9jdLnS8I3bJnXc2h3oJZt5ZeiV3qyPSF+B2E=";
export const THEME_KEY_ID = "s2-theme-2026-v1";
const MAX_ENVELOPE_BYTES = 96 * 1024;
const TIMEOUT_MS = 8_000;
const CACHE_FILE = "verified-theme-v1.json";
const MAX_SESSION_KEY_LENGTH = 8192;

export interface ThemeServiceOptions {
    serverUrl: string | undefined;
    userDataPath: string;
    fetch?: typeof globalThis.fetch;
    timeoutMs?: number;
    publicKeyDer?: string;
}

export class SeventwosThemeService {
    private signedIn = false;
    private sessionKey: string | undefined;
    private generation = 0;
    private activeController: AbortController | undefined;
    private refreshPromise: Promise<ThemeV1> | undefined;
    private logoutPromise: Promise<void> | undefined;
    private current: ThemeV1 = STOCK_THEME;
    private readonly serverUrl: URL | undefined;
    private readonly cachePath: string;
    private readonly fetchImpl: typeof globalThis.fetch;
    private readonly publicKey;

    public constructor(private readonly options: ThemeServiceOptions) {
        this.publicKey = createPublicKey({
            key: Buffer.from(options.publicKeyDer ?? THEME_PUBLIC_KEY_DER, "base64"),
            format: "der",
            type: "spki",
        });
        this.serverUrl = this.validateServerUrl(options.serverUrl);
        this.cachePath = path.join(options.userDataPath, CACHE_FILE);
        this.fetchImpl = options.fetch ?? globalThis.fetch;
    }

    private validateServerUrl(input: string | undefined): URL | undefined {
        try {
            if (!input) return;
            const url = new URL(input);
            if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search) return;
            return url;
        } catch {
            return;
        }
    }

    public verifyEnvelopeText(text: string): ThemeV1 {
        if (Buffer.byteLength(text) > MAX_ENVELOPE_BYTES) throw new Error("Theme envelope too large");
        const envelope = parseEnvelope(JSON.parse(text));
        if (envelope.keyId !== THEME_KEY_ID) throw new Error("Unknown theme key");
        const payload = decodePayloadBytes(envelope);
        if (!verify(null, payload, this.publicKey, Buffer.from(envelope.signature, "base64"))) {
            throw new Error("Invalid theme signature");
        }
        return parseTheme(JSON.parse(payload.toString("utf8")));
    }

    public async login(sessionKey?: string): Promise<void> {
        if (sessionKey === undefined || (typeof sessionKey === "string" && sessionKey.trim().length === 0)) return;
        if (
            sessionKey !== undefined &&
            (typeof sessionKey !== "string" ||
                sessionKey.length === 0 ||
                sessionKey.length > MAX_SESSION_KEY_LENGTH ||
                sessionKey.trim().length !== sessionKey.length)
        ) {
            throw new TypeError("Invalid session key");
        }
        if (this.logoutPromise) await this.logoutPromise;
        const identity = sessionKey ? createHash("sha256").update(sessionKey).digest("base64") : undefined;
        if (this.signedIn && this.sessionKey === identity) return this.refreshPromise?.then(() => undefined);
        if (this.signedIn && this.sessionKey !== identity) {
            const generation = ++this.generation;
            this.activeController?.abort();
            const pendingRefresh = this.refreshPromise;
            this.refreshPromise = undefined;
            this.current = STOCK_THEME;
            await pendingRefresh?.catch(() => undefined);
            if (!this.isCurrentSession(generation) || this.logoutPromise) return;
            await rm(this.cachePath, { force: true });
            if (!this.isCurrentSession(generation) || this.logoutPromise) return;
        }
        if (this.logoutPromise) return;
        this.signedIn = true;
        this.sessionKey = identity;
        await this.refresh();
    }

    public async logout(): Promise<void> {
        if (this.logoutPromise) return this.logoutPromise;
        this.signedIn = false;
        this.sessionKey = undefined;
        ++this.generation;
        this.activeController?.abort();
        this.current = STOCK_THEME;
        const pendingRefresh = this.refreshPromise;
        this.refreshPromise = undefined;
        const promise = (async () => {
            await pendingRefresh?.catch(() => undefined);
            await rm(this.cachePath, { force: true });
        })().finally(() => {
            if (this.logoutPromise === promise) this.logoutPromise = undefined;
        });
        this.logoutPromise = promise;
        return promise;
    }

    public async getVerifiedTheme(): Promise<ThemeV1> {
        if (!this.signedIn) return STOCK_THEME;
        return this.current;
    }

    private async refresh(): Promise<ThemeV1> {
        if (this.refreshPromise) return this.refreshPromise;
        const generation = this.generation;
        const promise = this.load(generation).finally(() => {
            if (this.refreshPromise === promise) this.refreshPromise = undefined;
        });
        this.refreshPromise = promise;
        return promise;
    }

    private async load(generation = this.generation): Promise<ThemeV1> {
        try {
            if (!this.serverUrl) throw new Error("Theme server not configured");
            const controller = new AbortController();
            this.activeController?.abort();
            this.activeController = controller;
            const timeout = setTimeout(() => controller.abort(), this.options.timeoutMs ?? TIMEOUT_MS);
            try {
                const response = await this.fetchImpl(this.serverUrl, {
                    method: "GET",
                    redirect: "error",
                    credentials: "omit",
                    cache: "no-store",
                    signal: controller.signal,
                    headers: { accept: "application/json" },
                });
                if (
                    !response.ok ||
                    response.redirected ||
                    (response.url && new URL(response.url).origin !== this.serverUrl.origin)
                )
                    throw new Error("Invalid theme response");
                const declared = Number(response.headers.get("content-length"));
                if (declared > MAX_ENVELOPE_BYTES) throw new Error("Theme response too large");
                const reader = response.body?.getReader();
                if (!reader) throw new Error("Theme response has no body");
                const chunks: Uint8Array[] = [];
                let length = 0;
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    length += value.byteLength;
                    if (length > MAX_ENVELOPE_BYTES) {
                        await reader.cancel();
                        throw new Error("Theme response too large");
                    }
                    chunks.push(value);
                }
                const text = Buffer.concat(chunks).toString("utf8");
                const theme = this.verifyEnvelopeText(text);
                if (!this.isCurrentSession(generation)) return STOCK_THEME;
                await this.writeCache(text, generation);
                if (!this.isCurrentSession(generation)) return STOCK_THEME;
                this.current = theme;
                return theme;
            } finally {
                clearTimeout(timeout);
                if (this.activeController === controller) this.activeController = undefined;
            }
        } catch (error) {
            if (!this.isCurrentSession(generation)) return STOCK_THEME;
            console.warn("Failed to fetch or verify signed theme; trying cache", error);
            try {
                const cached = await readFile(this.cachePath, "utf8");
                const theme = this.verifyEnvelopeText(cached);
                if (!this.isCurrentSession(generation)) return STOCK_THEME;
                this.current = theme;
                return theme;
            } catch (cacheError) {
                if (!this.isCurrentSession(generation)) return STOCK_THEME;
                console.warn("Failed to load or verify cached signed theme", cacheError);
                this.current = STOCK_THEME;
                return STOCK_THEME;
            }
        }
    }

    private isCurrentSession(generation: number): boolean {
        return this.signedIn && this.generation === generation;
    }

    private async writeCache(envelope: string, generation: number): Promise<void> {
        if (!this.isCurrentSession(generation)) return;
        const directory = path.dirname(this.cachePath);
        const temporary = `${this.cachePath}.${randomBytes(16).toString("hex")}.tmp`;
        await mkdir(directory, { recursive: true });
        if (!this.isCurrentSession(generation)) return;
        await writeFile(temporary, envelope, { encoding: "utf8", mode: 0o600, flag: "wx" });
        try {
            if (this.isCurrentSession(generation)) await rename(temporary, this.cachePath);
        } finally {
            await rm(temporary, { force: true });
        }
    }
}
