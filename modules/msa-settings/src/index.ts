/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import type { Api, Module, ModuleFactory } from "@element-hq/element-web-module-api";

export const MSA_SWITCHER_FEATURE_FLAG = "feature_msa_local_switcher";
export const MSA_MODEL_SETTING_KEY = "Electron.msaModel";
export const ALLOWED_MSA_MODEL_IDS = ["msa-small-int8", "msa-medium-int8"] as const;

const ALLOWED_MSA_MODEL_ID_SET = new Set<string>(ALLOWED_MSA_MODEL_IDS);
const MSA_MODEL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const RAW_BASE_EXTENSIONS = [".safetensors", ".gguf", ".bin", ".pt", ".pth", ".ckpt", ".onnx"] as const;

export interface ElectronSettingsBridge {
    getSettingValue(settingName: string): Promise<unknown>;
    setSettingValue(settingName: string, value: unknown): Promise<void>;
}

export type MsaSettingsBridgeResolver = () => ElectronSettingsBridge | null;

let activeModule: MsaSettingsModule | null = null;
let bridgeResolver: MsaSettingsBridgeResolver | null = null;

function setActiveModule(mod: MsaSettingsModule | null): void {
    activeModule = mod;
}

function isElectronSettingsBridge(candidate: unknown): candidate is ElectronSettingsBridge {
    return (
        typeof candidate === "object" &&
        candidate !== null &&
        typeof (candidate as ElectronSettingsBridge).getSettingValue === "function" &&
        typeof (candidate as ElectronSettingsBridge).setSettingValue === "function"
    );
}

export function setMsaSettingsBridgeResolver(resolver: MsaSettingsBridgeResolver | null): void {
    bridgeResolver = resolver;
}

export function getMsaSettingsBridge(): ElectronSettingsBridge | null {
    if (!bridgeResolver) return null;
    const resolved = bridgeResolver();
    return isElectronSettingsBridge(resolved) ? resolved : null;
}

export function isMsaSwitcherFeatureEnabled(features: unknown): boolean {
    if (!features || typeof features !== "object" || Array.isArray(features)) {
        return false;
    }
    return (features as Record<string, unknown>)[MSA_SWITCHER_FEATURE_FLAG] === true;
}

export function validateMsaModelId(value: unknown): string | null {
    if (value === null) return null;
    if (typeof value !== "string") {
        throw new TypeError("MSA model ID must be a string or null");
    }
    const trimmed = value.trim();
    if (
        trimmed.length === 0 ||
        trimmed.length > 256 ||
        [...trimmed].some((char) => char.charCodeAt(0) <= 0x1f || char.charCodeAt(0) === 0x7f)
    ) {
        throw new TypeError("MSA model ID must be a non-empty bounded string without control characters");
    }
    const lower = trimmed.toLowerCase();
    if (RAW_BASE_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
        throw new TypeError("Raw base model weight filenames are not allowed");
    }
    if (
        trimmed.startsWith(".") ||
        trimmed.includes("..") ||
        trimmed.includes("/") ||
        trimmed.includes("\\") ||
        trimmed.includes("%")
    ) {
        throw new TypeError("MSA model ID contains forbidden path or encoding characters");
    }
    if (!MSA_MODEL_ID_RE.test(trimmed) || !ALLOWED_MSA_MODEL_ID_SET.has(trimmed)) {
        throw new TypeError("MSA model ID must be an allowlisted MSA model ID or null");
    }
    return trimmed;
}

export class MsaSettingsModule implements Module {
    public static readonly moduleApiVersion = "^1.12.0 || ^2.0.0";
    private active = false;

    public constructor(private readonly api: Api) {}

    public isActive(): boolean {
        return this.active;
    }

    public async load(): Promise<void> {
        const features = this.api.config.get("features");
        if (!isMsaSwitcherFeatureEnabled(features)) {
            this.active = false;
            if (activeModule === this) {
                setActiveModule(null);
            }
            console.debug("MSA local switcher is dark-gated; skipping msa-settings activation.");
            return;
        }
        this.active = true;
        setActiveModule(this);
    }

    public async getSelectedModel(bridge: ElectronSettingsBridge): Promise<string | null> {
        if (!this.active) return null;
        try {
            const raw = await bridge.getSettingValue(MSA_MODEL_SETTING_KEY);
            return typeof raw === "string" && raw.length > 0 ? validateMsaModelId(raw) : null;
        } catch {
            return null;
        }
    }

    public async setSelectedModel(bridge: ElectronSettingsBridge, modelId: string | null): Promise<void> {
        if (!this.active) {
            throw new Error("MSA local switcher is disabled");
        }
        const validated = validateMsaModelId(modelId);
        try {
            await bridge.setSettingValue(MSA_MODEL_SETTING_KEY, validated);
        } catch {
            throw new Error("Failed to persist MSA model selection");
        }
    }
}

export async function getSelectedModel(bridge?: ElectronSettingsBridge): Promise<string | null> {
    if (!activeModule?.isActive()) return null;
    const resolved = bridge ?? getMsaSettingsBridge();
    if (!resolved) return null;
    return activeModule.getSelectedModel(resolved);
}

export async function setSelectedModel(modelId: string | null, bridge?: ElectronSettingsBridge): Promise<void> {
    if (!activeModule?.isActive()) {
        throw new Error("MSA local switcher is disabled");
    }
    const resolved = bridge ?? getMsaSettingsBridge();
    if (!resolved) {
        throw new Error("Electron settings bridge is unavailable");
    }
    return activeModule.setSelectedModel(resolved, modelId);
}

export default MsaSettingsModule satisfies ModuleFactory;
