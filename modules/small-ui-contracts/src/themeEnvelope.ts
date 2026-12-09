/*
Copyright 2026 Seventwos Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

export const THEME_ENVELOPE_KEY_ID = "small-ui-fixture-p256-v1";

export interface SmallUiTheme {
    contract: "seventwos.small-ui.theme";
    version: 1;
    mode: "dark";
    colors: {
        background: string;
        foreground: string;
        accent: string;
    };
}

export interface SignedThemeEnvelope {
    schema: "seventwos.small-ui.theme-envelope";
    schemaVersion: 1;
    algorithm: "ES256";
    keyId: typeof THEME_ENVELOPE_KEY_ID;
    payload: SmallUiTheme;
    signature: string;
}

export const signedThemeEnvelope = {
    schema: "seventwos.small-ui.theme-envelope",
    schemaVersion: 1,
    algorithm: "ES256",
    keyId: THEME_ENVELOPE_KEY_ID,
    payload: {
        contract: "seventwos.small-ui.theme",
        version: 1,
        mode: "dark",
        colors: {
            background: "#0b0d10",
            foreground: "#f5f7fa",
            accent: "#7c8cff",
        },
    },
    signature: "dThNAAJfm_ZiMl3ee62WhGbxCHj41JKTHQmQkWpcGR6b2ssq_0_FWo06bIJW-1Y5GEVfgc9Fcelj_3oGz-N5aw",
} as const satisfies SignedThemeEnvelope;

const THEME_PUBLIC_KEY = {
    kty: "EC",
    crv: "P-256",
    x: "Onm-dEehoR4BQ4iJWWKDzkTJosNQx2m19yNDjvvsxjw",
    y: "gypUWC1W6cjROUfgIs7dhyppESlqDieoEjXD_m6PLNI",
    ext: true,
} as const satisfies JsonWebKey;

export function canonicalizeTheme(theme: SmallUiTheme): ArrayBuffer {
    const canonical = JSON.stringify({
        contract: theme.contract,
        version: theme.version,
        mode: theme.mode,
        colors: {
            background: theme.colors.background,
            foreground: theme.colors.foreground,
            accent: theme.colors.accent,
        },
    });
    return new TextEncoder().encode(canonical).buffer;
}

function decodeBase64Url(value: string): ArrayBuffer {
    const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0)).buffer;
}

export async function verifySignedThemeEnvelope(envelope: SignedThemeEnvelope): Promise<boolean> {
    if (
        envelope.schema !== "seventwos.small-ui.theme-envelope" ||
        envelope.schemaVersion !== 1 ||
        envelope.algorithm !== "ES256" ||
        envelope.keyId !== THEME_ENVELOPE_KEY_ID
    ) {
        return false;
    }

    try {
        const publicKey = await crypto.subtle.importKey(
            "jwk",
            THEME_PUBLIC_KEY,
            { name: "ECDSA", namedCurve: "P-256" },
            false,
            ["verify"],
        );
        return await crypto.subtle.verify(
            { name: "ECDSA", hash: "SHA-256" },
            publicKey,
            decodeBase64Url(envelope.signature),
            canonicalizeTheme(envelope.payload),
        );
    } catch {
        return false;
    }
}
