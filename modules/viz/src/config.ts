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

export function parseVizConfig(value: unknown): VizModuleConfig {
    if (!isRecord(value) || Object.keys(value).sort().join(",") !== "mode,theme_url,trusted_keys") {
        throw new TypeError("Viz configuration fields do not match the v0.3 contract");
    }
    let url: URL;
    try {
        url = new URL(value.theme_url as string);
    } catch {
        throw new TypeError("Viz theme_url must be an absolute HTTP(S) URL");
    }
    if (
        (url.protocol !== "https:" && url.protocol !== "http:") ||
        (value.mode !== "light" && value.mode !== "dark") ||
        !isRecord(value.trusted_keys) ||
        Object.keys(value.trusted_keys).length !== 1 ||
        typeof value.trusted_keys[S2DL_APPROVED_KEY_ID] !== "string" ||
        value.trusted_keys[S2DL_APPROVED_KEY_ID].length === 0
    ) {
        throw new TypeError("Viz configuration does not contain the approved S2DL trust key and mode");
    }
    return value as unknown as VizModuleConfig;
}

declare module "@element-hq/element-web-module-api" {
    export interface Config {
        [CONFIG_KEY]?: VizModuleConfig;
    }
}
