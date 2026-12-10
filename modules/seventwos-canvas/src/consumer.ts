/*
Copyright 2026 Seventwos.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { NEUTRAL_THEME_VARIABLES, themeVariables, type S2dlMode, type S2dlThemePayload } from "./theme-contract";
import { verifyS2dlThemeEnvelope, type S2dlVerificationErrorCode, type S2dlVerificationOptions } from "./verifier";

export const DEFAULT_S2DL_CACHE_KEY = "seventwos:s2dl-theme:v0.3:cache";

export interface S2dlThemeCache {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}

export interface S2dlConsumerOptions {
    cache?: S2dlThemeCache;
    cacheKey?: string;
}

export type S2dlConsumerWarning = "cache-write-failed";

export type S2dlConsumerErrorCode =
    | S2dlVerificationErrorCode
    | "mode-mismatch"
    | "replay"
    | "cache-miss"
    | "cache-read-failed"
    | "cache-clear-failed"
    | "cache-invalid";

export interface S2dlActiveTheme {
    ok: true;
    status: "active" | "restored";
    mode: S2dlMode;
    payload: S2dlThemePayload;
    warnings: S2dlConsumerWarning[];
}

export interface S2dlFallbackTheme {
    ok: false;
    status: "fallback";
    mode: "neutral";
    code: S2dlConsumerErrorCode;
    message: string;
}

export type S2dlThemeResult = S2dlActiveTheme | S2dlFallbackTheme;

function applyVariables(target: HTMLElement, variables: Readonly<Record<string, string>>): void {
    for (const [name, value] of Object.entries(variables)) {
        target.style.setProperty(name, value);
    }
}

export function applyNeutralS2dlTheme(target: HTMLElement): void {
    applyVariables(target, NEUTRAL_THEME_VARIABLES);
    target.dataset.s2dlThemeMode = "neutral";
    target.dataset.s2dlThemeStatus = "fallback";
}

function applyVerifiedTheme(target: HTMLElement, payload: S2dlThemePayload, status: "active" | "restored"): void {
    applyVariables(target, themeVariables(payload));
    target.dataset.s2dlThemeMode = payload.mode;
    target.dataset.s2dlThemeStatus = status;
}

export class S2dlThemeConsumer {
    private readonly seenSignatures = new Set<string>();
    private readonly cache?: S2dlThemeCache;
    private readonly cacheKey: string;

    public constructor(options: S2dlConsumerOptions = {}) {
        this.cache = options.cache;
        this.cacheKey = options.cacheKey ?? DEFAULT_S2DL_CACHE_KEY;
    }

    public async apply(
        target: HTMLElement,
        source: string | Uint8Array,
        options: S2dlVerificationOptions & { expectedMode?: S2dlMode },
    ): Promise<S2dlThemeResult> {
        const verified = await verifyS2dlThemeEnvelope(source, options);
        if (!verified.ok) return this.fallback(target, verified, true);
        if (options.expectedMode && verified.payload.mode !== options.expectedMode) {
            return this.fallback(
                target,
                {
                    code: "mode-mismatch",
                    message: `Expected ${options.expectedMode} S2DL theme, received ${verified.payload.mode}`,
                },
                true,
            );
        }

        const replayId = `${verified.keyId}:${verified.signature}`;
        if (this.seenSignatures.has(replayId)) {
            return this.fallback(
                target,
                {
                    code: "replay",
                    message: "S2DL theme signature was already consumed in this session",
                },
                true,
            );
        }

        this.seenSignatures.add(replayId);
        applyVerifiedTheme(target, verified.payload, "active");
        const warnings: S2dlConsumerWarning[] = [];
        if (this.cache) {
            try {
                this.cache.setItem(this.cacheKey, JSON.stringify({ version: 1, envelope: verified.rawText }));
            } catch {
                warnings.push("cache-write-failed");
            }
        }
        return {
            ok: true,
            status: "active",
            mode: verified.payload.mode,
            payload: verified.payload,
            warnings,
        };
    }

    public async reload(
        target: HTMLElement,
        options: S2dlVerificationOptions & { expectedMode?: S2dlMode },
    ): Promise<S2dlThemeResult> {
        let cached: string | null;
        try {
            cached = this.cache?.getItem(this.cacheKey) ?? null;
        } catch {
            return this.failure(target, "cache-read-failed", "S2DL theme cache could not be read");
        }
        if (!cached) return this.failure(target, "cache-miss", "No cached S2DL theme is available");

        let envelope: string;
        try {
            const record: unknown = JSON.parse(cached);
            if (
                typeof record !== "object" ||
                record === null ||
                Array.isArray(record) ||
                Object.keys(record).sort().join(",") !== "envelope,version" ||
                (record as { version?: unknown }).version !== 1 ||
                typeof (record as { envelope?: unknown }).envelope !== "string"
            ) {
                throw new TypeError("invalid cache record");
            }
            envelope = (record as { envelope: string }).envelope;
        } catch {
            if (!this.discardCache()) {
                return this.failure(target, "cache-clear-failed", "Invalid S2DL theme cache could not be cleared");
            }
            return this.failure(target, "cache-invalid", "Cached S2DL theme metadata is invalid");
        }

        const verified = await verifyS2dlThemeEnvelope(envelope, options);
        if (!verified.ok) {
            if (!this.discardCache()) {
                return this.failure(target, "cache-clear-failed", "Invalid S2DL theme cache could not be cleared");
            }
            return this.fallback(target, verified, false);
        }
        if (options.expectedMode && verified.payload.mode !== options.expectedMode) {
            if (!this.discardCache()) {
                return this.failure(target, "cache-clear-failed", "Mismatched S2DL theme cache could not be cleared");
            }
            return this.failure(
                target,
                "mode-mismatch",
                `Cached S2DL theme mode is ${verified.payload.mode}, expected ${options.expectedMode}`,
            );
        }

        // A valid signature proves authenticity, not freshness. The envelope has no signed
        // issuance or expiry, so attacker-writable persistent storage can never be a safe
        // source of a new theme restoration (including after a fresh consumer is created).
        if (!this.discardCache()) {
            return this.failure(target, "cache-clear-failed", "Replayable S2DL theme cache could not be cleared");
        }
        return this.failure(target, "replay", "Cached S2DL themes cannot prove freshness; fetch a new signed theme");
    }

    public clearCache(): void {
        this.cache?.removeItem(this.cacheKey);
        this.seenSignatures.clear();
    }

    private fallback(
        target: HTMLElement,
        error: { code: S2dlConsumerErrorCode; message: string },
        clearCache: boolean,
    ): S2dlFallbackTheme {
        if (clearCache) {
            this.discardCache();
        }
        return this.failure(target, error.code, error.message);
    }

    private discardCache(): boolean {
        try {
            this.cache?.removeItem(this.cacheKey);
            return true;
        } catch {
            return false;
        }
    }

    private failure(target: HTMLElement, code: S2dlConsumerErrorCode, message: string): S2dlFallbackTheme {
        applyNeutralS2dlTheme(target);
        target.dataset.s2dlThemeError = code;
        return { ok: false, status: "fallback", mode: "neutral", code, message };
    }
}
