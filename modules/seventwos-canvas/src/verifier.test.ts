/*
Copyright 2026 Seventwos.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { createPrivateKey, sign } from "node:crypto";
import { describe, expect, it } from "vitest";

import { S2dlThemeConsumer } from "./consumer";
import { S2DL_MAX_ENVELOPE_BYTES, S2DL_SIGNING_DOMAIN, type S2dlMode } from "./theme-contract";
import { verifyS2dlThemeEnvelope } from "./verifier";

const TEST_PUBLIC_KEY = "ebVWLo/mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ=";
const TEST_PRIVATE_SEED = "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=";
const TRUSTED_KEYS = { "s2-theme-2026-v1": TEST_PUBLIC_KEY };
const COMMON_PAYLOAD = {
    colors: {
        blue: "oklch(0.58 0.18 255)",
        cyan: "oklch(0.78 0.13 220)",
        danger: "oklch(0.62 0.2 25)",
        success: "oklch(0.72 0.14 145)",
        warning: "oklch(0.82 0.16 80)",
    },
    contract: "seventwos-theme-envelope",
    dataviz: {
        categorical: "colorblind-safe",
        grid: "subtle",
        missing: "pattern",
        palette: [
            "oklch(0.58 0.18 255)",
            "oklch(0.70 0.16 220)",
            "oklch(0.72 0.14 145)",
            "oklch(0.82 0.16 80)",
            "oklch(0.62 0.2 25)",
        ],
    },
    design_language_version: "0.3",
    fonts: {
        attribution: "Inter is designed by Rasmus Andersson, licensed under the SIL Open Font License 1.1.",
        family: "Inter",
        license: "OFL-1.1",
    },
    icons: {
        slots: {
            brand: "seventwos",
            primary_action: "arrow-right",
            security: "shield",
            settings: "settings",
            status_success: "check-circle",
        },
    },
    system: "S2DL",
    version: 1,
};

interface Envelope {
    algorithm: "Ed25519";
    contract: "seventwos-theme-envelope";
    keyId: "s2-theme-2026-v1";
    payload: typeof COMMON_PAYLOAD & {
        mode: S2dlMode;
        surfaces: {
            background: string;
            muted: string;
            surface: string;
            text: string;
        };
    };
    signature: string;
    version: 1;
}

const ENVELOPES: Record<S2dlMode, Envelope> = {
    light: {
        algorithm: "Ed25519",
        contract: "seventwos-theme-envelope",
        keyId: "s2-theme-2026-v1",
        payload: {
            ...COMMON_PAYLOAD,
            mode: "light",
            surfaces: {
                background: "oklch(0.99 0.01 255)",
                muted: "oklch(0.48 0.04 255)",
                surface: "oklch(0.96 0.02 255)",
                text: "oklch(0.18 0.03 255)",
            },
        },
        signature: "ucsborMAgRB5XCm56OOTGN7CA9f3i1UvVcbjuTDuD+RB3+j2WZbKWChLjhxc1VNBElbhkbEL2ni2zc9FspcRDA==",
        version: 1,
    },
    dark: {
        algorithm: "Ed25519",
        contract: "seventwos-theme-envelope",
        keyId: "s2-theme-2026-v1",
        payload: {
            ...COMMON_PAYLOAD,
            mode: "dark",
            surfaces: {
                background: "oklch(0.16 0.03 255)",
                muted: "oklch(0.68 0.04 255)",
                surface: "oklch(0.21 0.04 255)",
                text: "oklch(0.93 0.02 255)",
            },
        },
        signature: "F4KReK5cCvuTiW+tOt02NISdrPaAgG+/yXsTELNVFU2KBvze/g1PItbrdvEmbeN2/Lr7BGXkR64W2gVsCQoyCQ==",
        version: 1,
    },
};

function clone<T>(value: T): T {
    return structuredClone(value);
}

function serialise(value: Envelope): string {
    return JSON.stringify(value);
}

function createTarget(): { target: HTMLElement; variables: Map<string, string> } {
    const variables = new Map<string, string>();
    const target = {
        dataset: {},
        style: {
            setProperty: (name: string, value: string) => variables.set(name, value),
        },
    } as unknown as HTMLElement;
    return { target, variables };
}

class MemoryCache {
    public readonly values = new Map<string, string>();

    public getItem(key: string): string | null {
        return this.values.get(key) ?? null;
    }

    public setItem(key: string, value: string): void {
        this.values.set(key, value);
    }

    public removeItem(key: string): void {
        this.values.delete(key);
    }
}

function sortForSignature(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(sortForSignature).join(",")}]`;
    if (value && typeof value === "object") {
        return `{${Object.keys(value)
            .sort()
            .map((key) => `${JSON.stringify(key)}:${sortForSignature((value as Record<string, unknown>)[key])}`)
            .join(",")}}`;
    }
    return JSON.stringify(value);
}

function signWithWrongDomain(envelope: Envelope): Envelope {
    const seed = Buffer.from(TEST_PRIVATE_SEED, "base64");
    const key = createPrivateKey({
        key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]),
        format: "der",
        type: "pkcs8",
    });
    const header = {
        contract: envelope.contract,
        version: envelope.version,
        keyId: envelope.keyId,
        algorithm: envelope.algorithm,
        payload: envelope.payload,
    };
    envelope.signature = sign(null, Buffer.from(`wrong-domain\0${sortForSignature(header)}`), key).toString("base64");
    return envelope;
}

describe("verifyS2dlThemeEnvelope", () => {
    it.each(["light", "dark"] as const)("verifies the exact client-deploy %s S2DL payload", async (mode) => {
        const result = await verifyS2dlThemeEnvelope(serialise(ENVELOPES[mode]), { trustedKeys: TRUSTED_KEYS });

        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.payload.mode).toBe(mode);
            expect(result.payload.design_language_version).toBe("0.3");
        }
    });

    it("rejects a tampered payload before values are consumed", async () => {
        const envelope = clone(ENVELOPES.light);
        envelope.payload.colors.blue = "oklch(0.20 0.18 255)";

        const result = await verifyS2dlThemeEnvelope(serialise(envelope), { trustedKeys: TRUSTED_KEYS });

        expect(result).toMatchObject({ ok: false, code: "invalid-signature" });
    });

    it("rejects the approved signature when signed for a different domain", async () => {
        const envelope = signWithWrongDomain(clone(ENVELOPES.light));

        const result = await verifyS2dlThemeEnvelope(serialise(envelope), { trustedKeys: TRUSTED_KEYS });

        expect(result).toMatchObject({ ok: false, code: "invalid-signature" });
        expect(result.ok ? "" : result.message).toContain("domain");
        expect(S2DL_SIGNING_DOMAIN).toBe("seventwos-theme-envelope-v1\0");
    });

    it("rejects an unknown key even if the trusted map contains it", async () => {
        const envelope = { ...clone(ENVELOPES.light), keyId: "unknown" };

        const result = await verifyS2dlThemeEnvelope(JSON.stringify(envelope), {
            trustedKeys: { ...TRUSTED_KEYS, unknown: TEST_PUBLIC_KEY },
        });

        expect(result).toMatchObject({ ok: false, code: "untrusted-key" });
    });

    it("rejects duplicate fields", async () => {
        const source = serialise(ENVELOPES.light).replace('"mode":"light"', '"mode":"light","mode":"dark"');

        const result = await verifyS2dlThemeEnvelope(source, { trustedKeys: TRUSTED_KEYS });

        expect(result).toMatchObject({ ok: false, code: "duplicate-field" });
    });

    it("rejects S2DL tokens outside the approved shape", async () => {
        const envelope = clone(ENVELOPES.light);
        envelope.payload.colors.blue = "var(--upstream-background)";

        const result = await verifyS2dlThemeEnvelope(serialise(envelope), { trustedKeys: TRUSTED_KEYS });

        expect(result).toMatchObject({ ok: false, code: "invalid-payload-shape" });
    });

    it("rejects envelopes above the 60 KiB source limit", async () => {
        const source = new TextEncoder().encode(`${serialise(ENVELOPES.light)}${" ".repeat(S2DL_MAX_ENVELOPE_BYTES)}`);

        const result = await verifyS2dlThemeEnvelope(source, { trustedKeys: TRUSTED_KEYS });

        expect(result).toMatchObject({ ok: false, code: "oversize" });
    });
});

describe("S2dlThemeConsumer", () => {
    it("maps both light and dark approved tokens and rejects an in-session replay", async () => {
        const { target, variables } = createTarget();
        const consumer = new S2dlThemeConsumer();

        const light = await consumer.apply(target, serialise(ENVELOPES.light), {
            trustedKeys: TRUSTED_KEYS,
            expectedMode: "light",
        });
        expect(light).toMatchObject({ ok: true, status: "active", mode: "light" });
        expect(variables.get("--s2dl-surface-background")).toBe("oklch(0.99 0.01 255)");

        const replay = await consumer.apply(target, serialise(ENVELOPES.light), {
            trustedKeys: TRUSTED_KEYS,
            expectedMode: "light",
        });
        expect(replay).toMatchObject({ ok: false, status: "fallback", mode: "neutral", code: "replay" });
        expect(target.dataset.s2dlThemeStatus).toBe("fallback");
        expect(variables.get("--s2dl-surface-background")).toBe("#ffffff");

        const darkConsumer = new S2dlThemeConsumer();
        const dark = await darkConsumer.apply(target, serialise(ENVELOPES.dark), {
            trustedKeys: TRUSTED_KEYS,
            expectedMode: "dark",
        });
        expect(dark).toMatchObject({ ok: true, status: "active", mode: "dark" });
        expect(variables.get("--s2dl-surface-background")).toBe("oklch(0.16 0.03 255)");
    });

    it("re-verifies and restores a cached envelope without applying corrupt cache", async () => {
        const cache = new MemoryCache();
        const first = createTarget();
        const second = createTarget();
        const firstConsumer = new S2dlThemeConsumer({ cache });

        await firstConsumer.apply(first.target, serialise(ENVELOPES.light), { trustedKeys: TRUSTED_KEYS });
        const restored = await new S2dlThemeConsumer({ cache }).reload(second.target, {
            trustedKeys: TRUSTED_KEYS,
            expectedMode: "light",
        });
        expect(restored).toMatchObject({ ok: true, status: "restored", mode: "light" });
        expect(second.variables.get("--s2dl-surface-text")).toBe("oklch(0.18 0.03 255)");

        for (const key of cache.values.keys()) {
            cache.values.set(key, '{"version":1,"envelope":"broken"}');
        }
        const corrupt = createTarget();
        const corruptResult = await new S2dlThemeConsumer({ cache }).reload(corrupt.target, {
            trustedKeys: TRUSTED_KEYS,
        });
        expect(corruptResult).toMatchObject({ ok: false, status: "fallback", code: "invalid-json" });
        expect(corrupt.target.dataset.s2dlThemeStatus).toBe("fallback");
        expect(cache.values.size).toBe(0);
    });
});
