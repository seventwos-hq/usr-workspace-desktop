/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "@element-hq/element-web-module-api";

import MsaSettingsModule, {
    ALLOWED_MSA_MODEL_IDS,
    createLocalAiSettings,
    createSupervisorPicker,
    createSupervisorPickerConfig,
    CUSTOM_SUPERVISOR_MODEL,
    MODEL_TIER_OVERRIDE_SETTING_KEY,
    SUPERVISOR_MODEL_CHOICES,
    getSelectedModel,
    isMsaSwitcherFeatureEnabled,
    MSA_MODEL_SETTING_KEY,
    setMsaSettingsBridgeResolver,
    setSelectedModel,
    validateMsaModelId,
    validateModelTierOverride,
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

    it("offers Private Endpoint and validates BYO remote model IDs", () => {
        expect(SUPERVISOR_MODEL_CHOICES).toEqual([CUSTOM_SUPERVISOR_MODEL]);
        expect(SUPERVISOR_MODEL_CHOICES).not.toContain("qwen3-0.6b");
        expect(SUPERVISOR_MODEL_CHOICES.at(-1)).toBe(CUSTOM_SUPERVISOR_MODEL);
        expect(createSupervisorPickerConfig("off", null)).toEqual({
            mode: "off",
            model: null,
            endpoint: null,
            chip: "off",
        });
        expect(() => createSupervisorPickerConfig("remote-org.model-v2", null)).toThrow(TypeError);
        expect(createSupervisorPickerConfig("remote-org.model-v2", "https://models.example/v1")).toEqual({
            mode: "custom",
            model: "remote-org.model-v2",
            endpoint: "https://models.example/v1",
            chip: "custom",
        });
        expect(createSupervisorPickerConfig("", null)).toEqual({
            mode: "off",
            model: null,
            endpoint: null,
            chip: "off",
        });
        for (const invalid of [
            "qwen3-0.6b",
            "../model",
            "dir/model",
            "dir\\model",
            "model%2Fname",
            "model name",
            "model\nname",
            "model\u0000name",
            "weights.gguf",
            "weights.safetensors",
            "weights.onnx",
            "weights.bin",
            "weights.pt",
            "weights.pth",
            "weights.ckpt",
        ]) {
            expect(() => createSupervisorPickerConfig(invalid, null)).toThrow(TypeError);
        }
        expect(createSupervisorPickerConfig(CUSTOM_SUPERVISOR_MODEL, "https://models.example/v1")).toEqual({
            mode: "custom",
            model: CUSTOM_SUPERVISOR_MODEL,
            endpoint: "https://models.example/v1",
            chip: "custom",
        });
        expect(createSupervisorPickerConfig("Custom", "https://models.example/v1")).toEqual({
            mode: "custom",
            model: CUSTOM_SUPERVISOR_MODEL,
            endpoint: "https://models.example/v1",
            chip: "custom",
        });
        expect(() => createSupervisorPickerConfig("unknown-model", null)).toThrow(TypeError);
        expect(createSupervisorPickerConfig("unknown-model", "https://models.example/v1")).toEqual({
            mode: "custom",
            model: "unknown-model",
            endpoint: "https://models.example/v1",
            chip: "custom",
        });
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
        expect(rootNode.querySelector).toHaveBeenCalledTimes(4);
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

    it("normalizes Local AI tier overrides", () => {
        expect(validateModelTierOverride("auto")).toBe("auto");
        expect(validateModelTierOverride("primary")).toBe("primary");
        expect(validateModelTierOverride("fallback")).toBe("fallback");
        expect(validateModelTierOverride("unsafe")).toBe("auto");
    });

    it("renders Local AI banners, refreshes hardware, persists overrides, and focuses supervisor endpoint", async () => {
        type FakeEl = {
            tagName: string;
            className: string;
            name: string;
            type: string;
            value: string;
            placeholder: string;
            autocomplete: string;
            textContent: string;
            hidden: boolean;
            disabled: boolean;
            dataset: Record<string, string>;
            attributes: Record<string, string>;
            children: FakeEl[];
            listeners: Map<string, Array<(event: Event) => void>>;
            append: (...nodes: FakeEl[]) => void;
            prepend: (...nodes: FakeEl[]) => void;
            setAttribute: (key: string, val: string) => void;
            getAttribute: (key: string) => string | null;
            addEventListener: (type: string, cb: (event: Event) => void) => void;
            dispatchEvent: (event: Event) => boolean;
            querySelector: (selector: string) => FakeEl | null;
            scrollIntoView: () => void;
            focus: () => void;
            click: () => void;
        };
        const fakeDoc: { activeElement: FakeEl | null; createElement: (tag: string) => FakeEl } = {
            activeElement: null,
            createElement(tag: string): FakeEl {
                let text = "";
                const el: FakeEl = {
                    tagName: tag.toUpperCase(),
                    className: "",
                    name: "",
                    type: "",
                    value: "",
                    placeholder: "",
                    autocomplete: "",
                    get textContent() {
                        return this.children.length > 0 ? this.children.map((c) => c.textContent).join("") : text;
                    },
                    set textContent(val: string) {
                        text = val;
                        this.children = [];
                    },
                    hidden: false,
                    disabled: false,
                    dataset: {},
                    attributes: {},
                    children: [],
                    listeners: new Map(),
                    append(...nodes: FakeEl[]) {
                        this.children.push(...nodes);
                    },
                    prepend(...nodes: FakeEl[]) {
                        this.children.unshift(...nodes);
                    },
                    setAttribute(key: string, val: string) {
                        this.attributes[key] = val;
                    },
                    getAttribute(key: string) {
                        return this.attributes[key] ?? null;
                    },
                    addEventListener(type: string, cb: (event: Event) => void) {
                        const list = this.listeners.get(type) ?? [];
                        list.push(cb);
                        this.listeners.set(type, list);
                    },
                    dispatchEvent(event: Event) {
                        for (const cb of this.listeners.get(event.type) ?? []) cb(event);
                        return true;
                    },
                    querySelector(selector: string): FakeEl | null {
                        const matches = (node: FakeEl): boolean => {
                            if (selector.startsWith(".")) {
                                return node.className.split(/\s+/).includes(selector.slice(1));
                            }
                            const attrMatch = /^([a-z]+)\[name="([^"]+)"\]$/.exec(selector);
                            if (attrMatch) {
                                return node.tagName.toLowerCase() === attrMatch[1] && node.name === attrMatch[2];
                            }
                            return false;
                        };
                        for (const child of this.children) {
                            if (matches(child)) return child;
                            const nested = child.querySelector(selector);
                            if (nested) return nested;
                        }
                        return null;
                    },
                    scrollIntoView() {},
                    focus() {
                        fakeDoc.activeElement = this;
                    },
                    click() {
                        this.dispatchEvent(new Event("click"));
                    },
                };
                return el;
            },
        };
        const previousDocument = (globalThis as { document?: unknown }).document;
        (globalThis as { document?: unknown }).document = fakeDoc;
        try {
            const root = fakeDoc.createElement("main") as unknown as HTMLElement & ParentNode;
            const statuses = [
                { reason: "fallback-active", tier: "fallback", detectedTier: "fallback", overrideApplied: false, overrideRejected: false },
                { reason: "below-minimum", tier: "disabled", detectedTier: "disabled", overrideApplied: false, overrideRejected: true },
                { reason: "low-disk", tier: "disabled", detectedTier: "fallback", overrideApplied: true, overrideRejected: false },
            ] as const;
            let index = 0;
            const bridge: ElectronSettingsBridge = {
                getSettingValue: vi.fn().mockResolvedValue("auto"),
                setSettingValue: vi.fn().mockResolvedValue(undefined),
                getS2InferHardwareStatus: vi.fn(async () => ({
                    ...statuses[index % statuses.length],
                    effectiveTier: statuses[index % statuses.length].tier,
                    overrideApplied: statuses[index % statuses.length].overrideApplied,
                    overrideRejected: statuses[index % statuses.length].overrideRejected,
                    totalRamBytes: 12 * 1024 ** 3,
                    freeRamBytes: 5 * 1024 ** 3,
                    freeDiskBytes: 4 * 1024 ** 3,
                    gpuBackend: "none" as const,
                    requirements: {
                        minimumTotalRamBytes: 8 * 1024 ** 3,
                        primaryTotalRamBytes: 16 * 1024 ** 3,
                        primaryFreeRamBytes: 10 * 1024 ** 3,
                        minimumFreeDiskBytes: 6 * 1024 ** 3,
                    },
                })),
            };
            createSupervisorPicker(root, bridge);
            const local = createLocalAiSettings(root, bridge);
            await vi.waitFor(() => expect(local.banner.textContent).toContain("Fallback active"));
            expect(local.warning.dataset.selection).toBe("auto");
            expect(local.warning.dataset.overrideApplied).toBe("false");
            expect(local.warning.hidden).toBe(true);
            local.select.value = "primary";
            local.select.dispatchEvent(new Event("change"));
            await vi.waitFor(() => expect(bridge.setSettingValue).toHaveBeenCalledWith(MODEL_TIER_OVERRIDE_SETTING_KEY, "primary"));
            await vi.waitFor(() => expect(local.warning.hidden).toBe(false));
            expect(local.warning.textContent).toContain("Primary override");
            expect(local.warning.dataset.selection).toBe("primary");
            local.select.value = "fallback";
            local.select.dispatchEvent(new Event("change"));
            await vi.waitFor(() => expect(bridge.setSettingValue).toHaveBeenCalledWith(MODEL_TIER_OVERRIDE_SETTING_KEY, "fallback"));
            await vi.waitFor(() => expect(local.warning.dataset.selection).toBe("fallback"));
            index = 1;
            local.checkAgain.click();
            await vi.waitFor(() => expect(local.banner.textContent).toContain("Below minimum"));
            await vi.waitFor(() => expect(local.warning.textContent).toContain("Fallback override was rejected"));
            expect(local.warning.dataset.overrideRejected).toBe("true");
            index = 2;
            local.checkAgain.click();
            await vi.waitFor(() => expect(local.banner.textContent).toContain("Low disk"));
            expect(local.warning.dataset.overrideApplied).toBe("true");
            local.addSupervisor.click();
            expect(root.querySelector<HTMLInputElement>('input[name="supervisor-endpoint"]')?.hidden).toBe(false);
            expect(fakeDoc.activeElement).toBe(root.querySelector('input[name="supervisor-endpoint"]'));
        } finally {
            (globalThis as { document?: unknown }).document = previousDocument;
        }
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
