/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { expect, describe, it, beforeEach, vi } from "vitest";
import { fs as memfs, vol } from "memfs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dialog } from "electron";

import { type ConfigOptions } from "./config.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

vi.mock("node:fs", () => ({ default: memfs }));
vi.mock("node:fs/promises", () => ({ default: memfs.promises }));

vi.mock("electron", () => ({
    app: {
        getPath: vi.fn().mockReturnValue("/Users/name/Library/Application Support/Seventwos Workspace"),
        whenReady: (): Promise<void> => Promise.resolve(),
    },
    dialog: {
        showMessageBox: vi.fn(),
    },
}));

beforeEach(() => {
    // Reset the state of the in-memory fs
    vol.reset();
});

describe("loadConfig", () => {
    let loadConfig: (localConfigPath: string | undefined) => Promise<ConfigOptions>;

    beforeEach(async () => {
        vol.fromJSON(
            {
                "../webapp.asar/config.json": JSON.stringify({
                    web_base_url: "https://chat.org.com",
                    default_hs_url: "https://matrix.org.com",
                }),
            },
            __dirname,
        );

        vi.resetModules();
        ({ loadConfig } = await import("./config.js"));
    });

    it("should ignore localConfigPath if does not exist", async () => {
        const config = await loadConfig("/invalid-path/custom-config.json");
        expect(config.brand).toBe("Seventwos Workspace");
        expect(config.web_base_url).toBe("https://chat.org.com");
        expect(config.default_hs_url).toBe("https://matrix.org.com");
    });

    it("should read localConfigPath if exists", async () => {
        vol.fromJSON({
            "/home/custom-config.json": JSON.stringify({
                brand: "foobar",
            }),
        });

        const config = await loadConfig("/home/custom-config.json");
        expect(config.brand).toBe("foobar");
    });

    it("should accept a string supervisor endpoint and reject invalid types", async () => {
        vol.fromJSON({
            "/home/custom-config.json": JSON.stringify({ supervisorEndpoint: "https://models.example/v1" }),
        });
        await expect(loadConfig("/home/custom-config.json")).resolves.toMatchObject({
            supervisorEndpoint: "https://models.example/v1",
        });
    });

    it("should omit a non-string supervisor endpoint config", async () => {
        vol.fromJSON({ "/home/custom-config.json": JSON.stringify({ supervisorEndpoint: 42 }) });
        const config = await loadConfig("/home/custom-config.json");
        expect(config).not.toHaveProperty("supervisorEndpoint");
    });
    it("should load default local config if exists", async () => {
        vol.fromJSON({
            "/Users/name/Library/Application Support/Seventwos Workspace/config.json": JSON.stringify({
                brand: "foobar",
            }),
        });

        const config = await loadConfig(undefined);
        expect(config.brand).toBe("foobar");
    });

    it("should apply defaults to any missing fields", async () => {
        vol.fromJSON({
            "/home/custom-config.json": JSON.stringify({
                brand: "foobar",
            }),
        });

        const config = await loadConfig("/home/custom-config.json");
        expect(config.help_url).toBe("https://workspace.seventwos.com");
        expect(config.web_base_url).toBe("https://chat.org.com");
    });

    it("should support all config files missing", async () => {
        vol.reset();
        vol.fromJSON(
            {
                "../webapp.asar/version": "v1.2.3",
            },
            __dirname,
        );

        const config = await loadConfig(undefined);
        expect(config.help_url).toBe("https://workspace.seventwos.com");
        expect(config.web_base_url).toBe("https://workspace.seventwos.com");
        expect(config.enable_auto_update).toBeUndefined();
    });

    it.each([null, [], 42])("should use defaults for invalid app config root %j", async (invalidConfig) => {
        vol.fromJSON(
            {
                "../webapp.asar/config.json": JSON.stringify(invalidConfig),
            },
            __dirname,
        );

        const config = await loadConfig(undefined);
        expect(config.web_base_url).toBe("https://workspace.seventwos.com");
        expect(config.brand).toBe("Seventwos Workspace");
    });

    it.each([
        ["null root", null],
        ["array root", []],
        ["scalar root", 42],
        ["brand type", { brand: 42 }],
        ["help_url type", { help_url: false }],
        ["web_base_url type", { web_base_url: [] }],
        ["default_is_url type", { default_is_url: 42 }],
        ["default_hs_url type", { default_hs_url: false }],
        ["default_server_name type", { default_server_name: null }],
        ["default_server_config type", { default_server_config: "server" }],
        ["enable_auto_update type", { enable_auto_update: "false" }],
    ])("should ignore a local config with invalid %s", async (_name, invalidConfig) => {
        vol.fromJSON({
            "/home/custom-config.json": JSON.stringify(invalidConfig),
        });

        const config = await loadConfig("/home/custom-config.json");
        expect(config.web_base_url).toBe("https://chat.org.com");
        expect(config.brand).toBe("Seventwos Workspace");
    });

    it("should ignore a local config with a non-array modules value", async () => {
        vol.fromJSON({
            "/home/custom-config.json": JSON.stringify({ modules: "module", invalid_marker: true }),
        });

        const config = await loadConfig("/home/custom-config.json");
        expect(config.modules).toBeUndefined();
        expect(config).not.toHaveProperty("invalid_marker");
    });

    it("should ignore a local config with a non-string modules element", async () => {
        vol.fromJSON({
            "/home/custom-config.json": JSON.stringify({ modules: ["module", 42], invalid_marker: true }),
        });

        const config = await loadConfig("/home/custom-config.json");
        expect(config.modules).toBeUndefined();
        expect(config).not.toHaveProperty("invalid_marker");
    });

    it("should ignore a local config with a non-string update_base_url", async () => {
        vol.fromJSON({
            "/home/custom-config.json": JSON.stringify({ update_base_url: 42, invalid_marker: true }),
        });

        const config = await loadConfig("/home/custom-config.json");
        expect(config.update_base_url).toBeUndefined();
        expect(config).not.toHaveProperty("invalid_marker");
    });

    it("should preserve unknown local config fields", async () => {
        vol.fromJSON({
            "/home/custom-config.json": JSON.stringify({ custom_setting: { nested: true } }),
        });

        const config = await loadConfig("/home/custom-config.json");
        expect(config).toMatchObject({ custom_setting: { nested: true } });
    });

    it.each(["__proto__", "constructor", "prototype"])(
        "should reject dangerous %s keys in app and local config objects",
        async (dangerousKey) => {
            const pollutionPayload = `{"${dangerousKey}":{"polluted":true}}`;
            vol.fromJSON(
                {
                    "../webapp.asar/config.json": pollutionPayload,
                },
                __dirname,
            );

            let config = await loadConfig(undefined);
            expect(config).not.toHaveProperty("polluted");
            expect(({} as Record<string, unknown>).polluted).toBeUndefined();

            vi.resetModules();
            ({ loadConfig } = await import("./config.js"));
            vol.fromJSON({
                "/home/custom-config.json": `{"nested":{"${dangerousKey}":{"polluted":true}},"invalid_marker":true}`,
            });

            config = await loadConfig("/home/custom-config.json");
            expect(config).not.toHaveProperty("nested");
            expect(config).not.toHaveProperty("invalid_marker");
            expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        },
    );
    it("should handle key conflicts around default homeserver config", async () => {
        vol.fromJSON({
            "/home/custom-config.json": JSON.stringify({
                default_server_name: "other-org.com",
            }),
        });

        const config = await loadConfig("/home/custom-config.json");
        expect(config.default_server_name).toBe("other-org.com");
        expect(config.default_hs_url).toBeUndefined();
        expect(config.default_server_config).toBeUndefined();
    });

    it("should map module paths correctly", async () => {
        vol.fromJSON(
            {
                "../webapp.asar/config.json": JSON.stringify({
                    web_base_url: "https://chat.org.com",
                    default_hs_url: "https://matrix.org.com",
                    modules: ["/modules/banner", "module2"],
                }),
            },
            __dirname,
        );

        const config = await loadConfig("/home/custom-config.json");
        expect(config.help_url).toBe("https://workspace.seventwos.com");
        expect(config.web_base_url).toBe("https://chat.org.com");
        expect(config.modules).toStrictEqual(["/webapp/modules/banner", "module2"]);
    });

    it("should show a dialog when encountering a SyntaxError", async () => {
        vol.fromJSON({
            "/home/custom-config.json": "NOT_JSON",
        });

        await loadConfig("/home/custom-config.json");
        expect(dialog.showMessageBox).toHaveBeenCalledWith({
            detail: "Unexpected token 'N', \"NOT_JSON\" is not valid JSON",
            message:
                "Your custom Seventwos Workspace configuration contains invalid JSON. " +
                "Please correct the problem and reopen Seventwos Workspace.",
            title: "Your Seventwos Workspace is misconfigured",
            type: "error",
        });
    });
});

describe("getConfig", () => {
    let loadConfig: (localConfigPath: string | undefined) => Promise<ConfigOptions>;
    let getConfig: () => ConfigOptions;

    beforeEach(async () => {
        vol.fromJSON(
            {
                "../webapp.asar/config.json": JSON.stringify({
                    web_base_url: "https://chat.org.com",
                }),
            },
            __dirname,
        );

        vi.resetModules();
        ({ loadConfig, getConfig } = await import("./config.js"));
    });

    it("should return undefined if loadConfig has not been called", () => {
        expect(getConfig()).toBeUndefined();
    });

    it("should return the config once it is loaded", async () => {
        const config = await loadConfig(undefined);
        expect(config.web_base_url).toBe("https://chat.org.com");
        expect(config).toStrictEqual(getConfig());
    });
});
