/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "@element-hq/element-web-module-api";

import MsaSettingsModule, {
    ALLOWED_MSA_MODEL_IDS,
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
