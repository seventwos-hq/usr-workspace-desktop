/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "@element-hq/element-web-module-api";

import MsaSettingsModule, {
    ALLOWED_MSA_MODEL_IDS,
    createSupervisorPickerConfig,
    CUSTOM_SUPERVISOR_MODEL,
    SUPERVISOR_MODEL_CHOICES,
    getSelectedModel,
    isMsaSwitcherFeatureEnabled,
    MSA_MODEL_SETTING_KEY,
    setMsaSettingsBridgeResolver,
    setSelectedModel,
    validateMsaModelId,
    type ElectronSettingsBridge,
} from "./index.js";

function makeApi(features: unknown): Api {
    return {
        config: {
            get: vi.fn((key: string) => (key === "features" ? features : undefined)),
        },
    } as unknown as Api;
}

describe("MsaSettingsModule", () => {
    afterEach(() => {
        setMsaSettingsBridgeResolver(null);
    });

    it("remains dark-gated when feature_msa_local_switcher is false or absent", async () => {
        expect(isMsaSwitcherFeatureEnabled(undefined)).toBe(false);
        expect(isMsaSwitcherFeatureEnabled({ feature_msa_local_switcher: false })).toBe(false);

        const mod = new MsaSettingsModule(makeApi({ feature_msa_local_switcher: false }));
        await mod.load();
        expect(mod.isActive()).toBe(false);

        const bridge: ElectronSettingsBridge = {
            getSettingValue: vi.fn(),
            setSettingValue: vi.fn(),
        };
        expect(await mod.getSelectedModel(bridge)).toBeNull();
        await expect(mod.setSelectedModel(bridge, "msa-small-int8")).rejects.toThrow("disabled");
        expect(bridge.setSettingValue).not.toHaveBeenCalled();

        setMsaSettingsBridgeResolver(() => bridge);
        expect(await getSelectedModel()).toBeNull();
        await expect(setSelectedModel("msa-small-int8")).rejects.toThrow("disabled");
    });

    it("activates when feature_msa_local_switcher is true and persists Electron.msaModel", async () => {
        const mod = new MsaSettingsModule(makeApi({ feature_msa_local_switcher: true }));
        await mod.load();
        expect(mod.isActive()).toBe(true);

        const bridge: ElectronSettingsBridge = {
            getSettingValue: vi.fn().mockResolvedValue("msa-small-int8"),
            setSettingValue: vi.fn().mockResolvedValue(undefined),
        };
        expect(await mod.getSelectedModel(bridge)).toBe("msa-small-int8");
        await mod.setSelectedModel(bridge, "  msa-medium-int8  ");
        expect(bridge.setSettingValue).toHaveBeenCalledWith(MSA_MODEL_SETTING_KEY, "msa-medium-int8");
    });

    it("exports module-level getSelectedModel/setSelectedModel via explicit resolver and entry loading", async () => {
        const entry = await import("./index.js");
        expect(typeof entry.getSelectedModel).toBe("function");
        expect(typeof entry.setSelectedModel).toBe("function");
        expect(entry.default).toBe(MsaSettingsModule);

        const EntryModule = entry.default;
        const mod = new EntryModule(makeApi({ feature_msa_local_switcher: true }));
        await mod.load();

        const bridge: ElectronSettingsBridge = {
            getSettingValue: vi.fn().mockResolvedValue("msa-small-int8"),
            setSettingValue: vi.fn().mockResolvedValue(undefined),
        };
        entry.setMsaSettingsBridgeResolver(() => null);
        expect(await entry.getSelectedModel()).toBeNull();
        await expect(entry.setSelectedModel("msa-small-int8")).rejects.toThrow("unavailable");

        (globalThis as { electron?: unknown }).electron = bridge;
        expect(await entry.getSelectedModel()).toBeNull();
        delete (globalThis as { electron?: unknown }).electron;

        entry.setMsaSettingsBridgeResolver(() => bridge);
        expect(await entry.getSelectedModel()).toBe("msa-small-int8");
        await entry.setSelectedModel("msa-medium-int8");
        expect(bridge.setSettingValue).toHaveBeenCalledWith(MSA_MODEL_SETTING_KEY, "msa-medium-int8");
    });

    it("offers 12 lab presets plus Private Endpoint and derives composer chips", () => {
        expect(SUPERVISOR_MODEL_CHOICES).toHaveLength(13);
        expect(SUPERVISOR_MODEL_CHOICES.filter((choice) => choice !== CUSTOM_SUPERVISOR_MODEL)).toHaveLength(12);
        expect(SUPERVISOR_MODEL_CHOICES.filter((choice) => choice === CUSTOM_SUPERVISOR_MODEL)).toHaveLength(1);
        expect(SUPERVISOR_MODEL_CHOICES).not.toContain("anthropic");
        expect(SUPERVISOR_MODEL_CHOICES.at(-1)).toBe(CUSTOM_SUPERVISOR_MODEL);
        expect(createSupervisorPickerConfig("off", null)).toEqual({
            mode: "off",
            model: null,
            endpoint: null,
            chip: "off",
        });
        expect(createSupervisorPickerConfig("msa-small-int8", "https://ignored.example")).toEqual({
            mode: "built-in",
            model: "msa-small-int8",
            endpoint: null,
            chip: "built-in",
        });
        expect(createSupervisorPickerConfig(CUSTOM_SUPERVISOR_MODEL, "https://models.example/v1")).toEqual({
            mode: "custom",
            model: CUSTOM_SUPERVISOR_MODEL,
            endpoint: "https://models.example/v1",
            chip: "custom",
        });
        expect(() => createSupervisorPickerConfig("unknown-model", null)).toThrow("verified preset");
        for (const endpoint of [
            "http://models.example",
            "https://localhost",
            "https://dev.local",
            "https://service.internal",
            "https://user:pass@models.example",
            "https://0x7f.1@10.0.0.1/v1",
            "https://10.0.0.1./v1",
            "https://255.255.255.255/v1",
            "https://[64:ff9b::7f00:1]/v1",
            "https://models.example:8443",
            "https://2130706433",
            "https://0x7f.0.0.1",
            "https://127.1",
            "https://0177.0.0.1",
            "https://100.64.0.1",
            "https://169.254.169.254/latest/meta-data",
            "https://[::]",
            "https://[::1]",
            "https://[fc00::1]",
            "https://[fe80::1]",
            "https://[ff02::1]",
            "https://[::ffff:169.254.1.1]",
            "https://[0:0:0:0:0:ffff:127.0.0.1]",
            "https://[::ffff:172.16.0.1]",
            "https://[::ffff:a9fe:101]",
            "https://[::ffff:0a00:1]",
            "https://[0:0:0:0:0:0:0:1]",
        ]) {
            expect(() => createSupervisorPickerConfig(CUSTOM_SUPERVISOR_MODEL, endpoint)).toThrow(TypeError);
        }
    });

    it("does not append a second supervisor picker when load is re-entered", async () => {
        const picker = {} as Element;
        const rootNode = {
            querySelector: vi.fn().mockReturnValue(picker),
        } as unknown as HTMLElement & ParentNode;
        const bridge: ElectronSettingsBridge = {
            getSettingValue: vi.fn(),
            setSettingValue: vi.fn(),
        };
        setMsaSettingsBridgeResolver(() => bridge);
        const api = makeApi({ feature_msa_local_switcher: true }) as Api & { rootNode: HTMLElement & ParentNode };
        api.rootNode = rootNode;
        const mod = new MsaSettingsModule(api);
        await mod.load();
        await mod.load();
        expect(rootNode.querySelector).toHaveBeenCalledTimes(2);
    });
    it("persists endpoint before model and rolls back failed supervisor selection writes", async () => {
        const mod = new MsaSettingsModule(makeApi({ feature_msa_local_switcher: true }));
        await mod.load();
        const calls: Array<[string, unknown]> = [];
        let failModel = true;
        const bridge: ElectronSettingsBridge = {
            getSettingValue: vi.fn((key) =>
                Promise.resolve(key.endsWith("Endpoint") ? "https://old.example" : CUSTOM_SUPERVISOR_MODEL),
            ),
            setSettingValue: vi.fn(async (key, value) => {
                calls.push([key, value]);
                if (key.endsWith("Model") && failModel) {
                    failModel = false;
                    throw new Error("storage failed");
                }
            }),
        };
        await expect(
            mod.setSupervisorPickerConfig(bridge, {
                mode: "custom",
                model: CUSTOM_SUPERVISOR_MODEL,
                endpoint: "https://new.example",
                chip: "custom",
            }),
        ).rejects.toThrow("Failed to persist");
        expect(calls).toEqual([
            ["Electron.supervisorEndpoint", "https://new.example/"],
            ["Electron.supervisorModel", CUSTOM_SUPERVISOR_MODEL],
            ["Electron.supervisorEndpoint", "https://old.example"],
            ["Electron.supervisorModel", CUSTOM_SUPERVISOR_MODEL],
        ]);
    });

    it("enforces strict MSA model ID allowlist and rejects unsafe inputs", () => {
        expect(ALLOWED_MSA_MODEL_IDS).toEqual(["msa-small-int8", "msa-medium-int8"]);
        expect(validateMsaModelId("  msa-small-int8  ")).toBe("msa-small-int8");
        expect(validateMsaModelId("msa-medium-int8")).toBe("msa-medium-int8");
        expect(validateMsaModelId(null)).toBeNull();

        for (const forbidden of [
            "model.safetensors",
            "base.gguf",
            "",
            "../msa-small-int8",
            "dir/msa-small-int8",
            "dir\\msa-small-int8",
            ".hidden",
            "msa%2Dsmall-int8",
            "unknown-model",
            "bad\nmodel",
        ]) {
            expect(() => validateMsaModelId(forbidden)).toThrow(TypeError);
        }
    });
});
