/*
Copyright 2026 Seventwos.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

export const TEST_PUBLIC_KEY = "ebVWLo/mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ=";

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

export const SIGNED_THEMES = {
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
} as const;
