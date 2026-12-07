/*
Copyright 2026 Seventwos.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

export const S2DL_CONTRACT = "seventwos-theme-envelope";
export const S2DL_ENVELOPE_VERSION = 1;
export const S2DL_DESIGN_LANGUAGE_VERSION = "0.3";
export const S2DL_APPROVED_KEY_ID = "s2-theme-2026-v1";
export const S2DL_SIGNATURE_ALGORITHM = "Ed25519";
export const S2DL_SIGNING_DOMAIN = "seventwos-theme-envelope-v1\0";
export const S2DL_MAX_ENVELOPE_BYTES = 60 * 1024;

export type S2dlMode = "light" | "dark";

export interface S2dlThemePayload {
    colors: {
        blue: string;
        cyan: string;
        danger: string;
        success: string;
        warning: string;
    };
    contract: typeof S2DL_CONTRACT;
    dataviz: {
        categorical: "colorblind-safe";
        grid: "subtle";
        missing: "pattern";
        palette: [string, string, string, string, string];
    };
    design_language_version: typeof S2DL_DESIGN_LANGUAGE_VERSION;
    fonts: {
        attribution: "Inter is designed by Rasmus Andersson, licensed under the SIL Open Font License 1.1.";
        family: "Inter";
        license: "OFL-1.1";
    };
    icons: {
        slots: {
            brand: "seventwos";
            primary_action: "arrow-right";
            security: "shield";
            settings: "settings";
            status_success: "check-circle";
        };
    };
    mode: S2dlMode;
    surfaces: {
        background: string;
        muted: string;
        surface: string;
        text: string;
    };
    system: "S2DL";
    version: typeof S2DL_ENVELOPE_VERSION;
}

export const NEUTRAL_THEME_VARIABLES = {
    "--s2dl-color-blue": "#1d4ed8",
    "--s2dl-color-cyan": "#0e7490",
    "--s2dl-color-danger": "#b91c1c",
    "--s2dl-color-success": "#15803d",
    "--s2dl-color-warning": "#92400e",
    "--s2dl-surface-background": "#ffffff",
    "--s2dl-surface-muted": "#4b5563",
    "--s2dl-surface-panel": "#f3f4f6",
    "--s2dl-surface-text": "#111827",
    "--s2dl-dataviz-1": "#1d4ed8",
    "--s2dl-dataviz-2": "#0e7490",
    "--s2dl-dataviz-3": "#15803d",
    "--s2dl-dataviz-4": "#92400e",
    "--s2dl-dataviz-5": "#b91c1c",
} as const;

export type S2dlCssVariable = keyof typeof NEUTRAL_THEME_VARIABLES;

export function themeVariables(payload: S2dlThemePayload): Readonly<Record<S2dlCssVariable, string>> {
    return {
        "--s2dl-color-blue": payload.colors.blue,
        "--s2dl-color-cyan": payload.colors.cyan,
        "--s2dl-color-danger": payload.colors.danger,
        "--s2dl-color-success": payload.colors.success,
        "--s2dl-color-warning": payload.colors.warning,
        "--s2dl-surface-background": payload.surfaces.background,
        "--s2dl-surface-muted": payload.surfaces.muted,
        "--s2dl-surface-panel": payload.surfaces.surface,
        "--s2dl-surface-text": payload.surfaces.text,
        "--s2dl-dataviz-1": payload.dataviz.palette[0],
        "--s2dl-dataviz-2": payload.dataviz.palette[1],
        "--s2dl-dataviz-3": payload.dataviz.palette[2],
        "--s2dl-dataviz-4": payload.dataviz.palette[3],
        "--s2dl-dataviz-5": payload.dataviz.palette[4],
    };
}
