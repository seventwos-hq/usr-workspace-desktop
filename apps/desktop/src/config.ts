/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { app, dialog } from "electron";
import path from "node:path";
import { type ResolveDefaults, type DesktopConfigJson, type JsonDocument } from "shared-types";

import { getAsarPath } from "./asar.js";
import { loadJsonFile } from "./utils.js";

type SeventwosDesktopConfigJson = DesktopConfigJson & {
    enable_auto_update?: boolean;
    supervisorEndpoint?: string;
};

const stringConfigProps = [
    "brand",
    "help_url",
    "web_base_url",
    "default_is_url",
    "default_hs_url",
    "default_server_name",
    "update_base_url",
] as const;

const forbiddenConfigKeys = new Set(["__proto__", "constructor", "prototype"]);

function containsForbiddenConfigKey(value: unknown): boolean {
    if (value === null || typeof value !== "object") return false;

    return Object.entries(value).some(
        ([key, child]) => forbiddenConfigKeys.has(key) || containsForbiddenConfigKey(child),
    );
}

function isConfigObject(value: unknown): value is SeventwosDesktopConfigJson {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
    if (containsForbiddenConfigKey(value)) return false;

    const config = value as Record<string, unknown>;
    if (stringConfigProps.some((key) => key in config && typeof config[key] !== "string")) return false;
    if ("default_server_config" in config) {
        const serverConfig = config.default_server_config;
        if (serverConfig === null || typeof serverConfig !== "object" || Array.isArray(serverConfig)) return false;
    }
    if ("modules" in config) {
        const modules = config.modules;
        if (!Array.isArray(modules) || modules.some((module) => typeof module !== "string")) return false;
    }
    if ("supervisorEndpoint" in config && typeof config.supervisorEndpoint !== "string") return false;
    return !("enable_auto_update" in config && typeof config.enable_auto_update !== "boolean");
}

export type ConfigOptions = ResolveDefaults<DesktopConfigJson, typeof DEFAULTS> &
    Pick<SeventwosDesktopConfigJson, "enable_auto_update" | "supervisorEndpoint">;

const ConfigFilename = "config.json";

let config: ConfigOptions;

const homeserverProps = ["default_is_url", "default_hs_url", "default_server_name", "default_server_config"] as const;

function loadLocalConfigFile(location: string | undefined): JsonDocument {
    if (location) {
        console.log("Loading local config: " + location);
        return loadJsonFile(location);
    } else {
        const configDir = app.getPath("userData");
        console.log(`Loading local config: ${path.join(configDir, ConfigFilename)}`);
        return loadJsonFile(configDir, ConfigFilename);
    }
}

const DEFAULTS = {
    brand: "Seventwos Workspace",
    help_url: "https://workspace.seventwos.com",
    web_base_url: "https://workspace.seventwos.com",
} satisfies DesktopConfigJson;

function applyDefaults(conf: SeventwosDesktopConfigJson): asserts conf is ConfigOptions {
    conf.brand ||= DEFAULTS.brand;
    conf.help_url ||= DEFAULTS.help_url;
    conf.web_base_url ||= DEFAULTS.web_base_url;
}

let loadConfigPromise: Promise<ConfigOptions> | undefined;
// Loads the config from asar, and applies a config.json from userData atop if one exists
// Writes config to `global.vectorConfig`. Idempotent, returns the same promise on subsequent calls.
export function loadConfig(localConfigPath: string | undefined): Promise<ConfigOptions> {
    if (loadConfigPromise) return loadConfigPromise;

    async function actuallyLoadConfig(): Promise<ConfigOptions> {
        const asarPath = await getAsarPath();

        try {
            console.log(`Loading app config: ${path.join(asarPath, ConfigFilename)}`);
            const loadedConfig: unknown = loadJsonFile(asarPath, ConfigFilename);
            if (!isConfigObject(loadedConfig)) throw new TypeError("Invalid app configuration shape");
            applyDefaults(loadedConfig);
            config = loadedConfig;
        } catch {
            // it would be nice to check the error code here and bail if the config
            // is unparsable, but we get MODULE_NOT_FOUND in the case of a missing
            // file or invalid json, so node is just very unhelpful.
            // Continue with the defaults (ie. an empty config)
            config = { ...DEFAULTS };
        }

        try {
            // Load local config and use it to override values from the one baked with the build
            const localConfig: unknown = loadLocalConfigFile(localConfigPath);
            if (!isConfigObject(localConfig)) throw new TypeError("Invalid local configuration shape");

            // If the local config has a homeserver defined, don't use the homeserver from the build
            // config. This is to avoid a problem where Riot thinks there are multiple homeservers
            // defined, and panics as a result.
            if (Object.keys(localConfig).some((k) => homeserverProps.includes(<any>k))) {
                for (const key of homeserverProps) {
                    delete config[key];
                }
            }

            config = Object.assign(config, localConfig);
        } catch (e) {
            if (e instanceof SyntaxError) {
                await app.whenReady();
                void dialog.showMessageBox({
                    type: "error",
                    title: `Your ${config.brand} is misconfigured`,
                    message:
                        `Your custom ${config.brand} configuration contains invalid JSON. ` +
                        `Please correct the problem and reopen ${config.brand}.`,
                    detail: e.message || "",
                });
            }

            // Could not load local config, this is expected in most cases.
        }

        // Tweak modules paths as they assume the root is at the same level as webapp, but for `vector://vector/webapp` it is not.
        if (Array.isArray(config.modules)) {
            config.modules = config.modules.map((m) => {
                if (m.startsWith("/")) {
                    return "/webapp" + m;
                }
                return m;
            });
        }

        // Apply defaults again in case the local config had an explicit null/undefined value for required keys.
        applyDefaults(config);
        return config;
    }
    loadConfigPromise = actuallyLoadConfig();
    return loadConfigPromise;
}

export function getConfig(): ConfigOptions {
    return config;
}
