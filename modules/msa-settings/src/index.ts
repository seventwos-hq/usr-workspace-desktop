/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import type { Api, Module, ModuleFactory } from "@element-hq/element-web-module-api";

import { classifySupervisorHost, isObfuscatedIpv4, parseCanonicalIpv4 } from "./supervisor-host.js";
export { classifySupervisorHost, isBlockedIpv4, parseCanonicalIpv4 } from "./supervisor-host.js";

export const MSA_SWITCHER_FEATURE_FLAG = "feature_msa_local_switcher";
export const MSA_MODEL_SETTING_KEY = "Electron.msaModel";
export const SUPERVISOR_MODEL_SETTING_KEY = "Electron.supervisorModel";
export const SUPERVISOR_ENDPOINT_SETTING_KEY = "Electron.supervisorEndpoint";
export const MODEL_TIER_OVERRIDE_SETTING_KEY = "Electron.modelTierOverride";

export type ModelTierOverride = "auto" | "primary" | "fallback";
export interface HardwareStatus {
    tier: "primary" | "fallback" | "disabled";
    detectedTier: "primary" | "fallback" | "disabled";
    effectiveTier: "primary" | "fallback" | "disabled";
    reason: "ok" | "fallback-active" | "below-minimum" | "low-disk" | "probe-failed";
    overrideApplied: boolean;
    overrideRejected: boolean;
    totalRamBytes: number | null;
    freeRamBytes: number | null;
    freeDiskBytes: number | null;
    gpuBackend: "metal" | "cuda" | "vulkan" | "none" | null;
    requirements: {
        minimumTotalRamBytes: number;
        primaryTotalRamBytes: number;
        primaryFreeRamBytes: number;
        minimumFreeDiskBytes: number;
    };
}


export const SUPERVISOR_MODEL_PRESETS = [] as const;
export type SupervisorModelPreset = (typeof SUPERVISOR_MODEL_PRESETS)[number] | "custom" | (string & {});
export const SUPERVISOR_MODEL_CHOICES = ["custom"] as const;
export const CUSTOM_SUPERVISOR_MODEL = "custom";
export type SupervisorModelMode = "off" | "custom";

export interface SupervisorPickerConfig {
    mode: SupervisorModelMode;
    model: SupervisorModelPreset | null;
    endpoint: string | null;
    chip: "off" | "custom";
}

export const ALLOWED_MSA_MODEL_IDS = ["msa-small-int8", "msa-medium-int8"] as const;

const ALLOWED_MSA_MODEL_ID_SET = new Set<string>(ALLOWED_MSA_MODEL_IDS);
const MSA_MODEL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const RAW_BASE_EXTENSIONS = [".safetensors", ".gguf", ".bin", ".pt", ".pth", ".ckpt", ".onnx"] as const;

export interface ElectronSettingsBridge {
    getSettingValue(settingName: string): Promise<unknown>;
    setSettingValue(settingName: string, value: unknown): Promise<void>;
    getS2InferHardwareStatus?(): Promise<HardwareStatus>;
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

export function validateSupervisorModel(value: unknown): SupervisorModelPreset | null {
    if (value === null || value === "" || value === "off") return null;
    if (
        typeof value !== "string" ||
        value.length === 0 ||
        value.length > 256 ||
        [...value].some(
            (char) => char.charCodeAt(0) <= 0x20 || char.charCodeAt(0) === 0x7f || char.charCodeAt(0) > 0x7e,
        ) ||
        value.includes("..") ||
        value.includes("/") ||
        value.includes("\\") ||
        value.includes("%") ||
        value.toLowerCase() === "qwen3-0.6b" ||
        RAW_BASE_EXTENSIONS.some((extension) => value.toLowerCase().endsWith(extension))
    ) {
        throw new TypeError("Supervisor model must be a strict remote model ID, empty, off, or null");
    }
    if (value.toLowerCase() === "custom") return "custom";
    return value;
}

const PRIVATE_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".home"] as const;

function validateSupervisorEndpoint(value: unknown): string {
    if (
        typeof value !== "string" ||
        value.length > 2048 ||
        [...value].some((char) => char.charCodeAt(0) <= 0x1f || char.charCodeAt(0) === 0x7f)
    ) {
        throw new TypeError("Custom supervisor endpoints must be bounded HTTPS URLs");
    }
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new TypeError("Custom supervisor endpoint is not a valid URL");
    }
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    const schemeSeparator = value.indexOf("//");
    if (schemeSeparator < 0) {
        throw new TypeError("Custom supervisor endpoint is not a valid HTTPS URL");
    }
    const authority = value.slice(schemeSeparator + 2).split(/[/?#]/, 1)[0];
    const authorityHost = authority.replace(/:\d+$/, "").toLowerCase();
    if (isObfuscatedIpv4(authorityHost) && parseCanonicalIpv4(authorityHost) === null) {
        throw new TypeError("Custom supervisor endpoints must not use an obfuscated IP address");
    }
    if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) {
        throw new TypeError("Custom supervisor endpoints must use HTTPS without credentials or a custom port");
    }
    if (
        host === "localhost" ||
        PRIVATE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix)) ||
        classifySupervisorHost(host) !== "public"
    ) {
        throw new TypeError("Custom supervisor endpoints must not target localhost or a private IP address");
    }
    return url.toString();
}

export function createSupervisorPickerConfig(model: unknown, endpoint: unknown): SupervisorPickerConfig {
    const selected = validateSupervisorModel(model);
    if (selected === null) return { mode: "off", model: null, endpoint: null, chip: "off" };
    if (typeof endpoint !== "string") {
        throw new TypeError("Custom supervisor endpoints must use HTTPS");
    }
    return {
        mode: "custom",
        model: selected,
        endpoint: validateSupervisorEndpoint(endpoint),
        chip: "custom",
    };
}

const GIB = 1024 ** 3;

function formatGiB(bytes: number | null): string {
    return bytes === null ? "Unavailable" : `${(bytes / GIB).toFixed(1)} GiB`;
}

export function validateModelTierOverride(value: unknown): ModelTierOverride {
    return value === "primary" || value === "fallback" ? value : "auto";
}

export interface LocalAiSettingsElements {
    host: HTMLElement;
    select: HTMLSelectElement;
    warning: HTMLElement;
    banner: HTMLElement;
    checkAgain: HTMLButtonElement;
    addSupervisor: HTMLButtonElement;
}

export function createLocalAiSettings(root: ParentNode, bridge: ElectronSettingsBridge): LocalAiSettingsElements {
    const host = document.createElement("section");
    host.className = "msa-local-ai-settings";
    host.setAttribute("aria-label", "Local AI");
    const heading = document.createElement("h2");
    heading.textContent = "Local AI";
    const label = document.createElement("label");
    label.textContent = "Hardware tier";
    const select = document.createElement("select");
    select.name = "local-ai-tier";
    select.setAttribute("aria-label", "Hardware tier");
    for (const [value, text] of [["auto", "Auto (default)"], ["primary", "Primary"], ["fallback", "Fallback"]]) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = text;
        select.append(option);
    }
    label.append(select);
    const warning = document.createElement("p");
    warning.className = "msa-local-ai-settings__warning";
    warning.setAttribute("role", "alert");
    warning.hidden = true;
    const banner = document.createElement("div");
    banner.className = "msa-local-ai-settings__banner";
    banner.setAttribute("role", "status");
    banner.hidden = true;
    const bannerText = document.createElement("p");
    const actions = document.createElement("div");
    actions.className = "msa-local-ai-settings__actions";
    const checkAgain = document.createElement("button");
    checkAgain.type = "button";
    checkAgain.textContent = "Check again";
    const addSupervisor = document.createElement("button");
    addSupervisor.type = "button";
    addSupervisor.textContent = "Add Supervisor endpoint";
    actions.append(checkAgain, addSupervisor);
    banner.append(bannerText, actions);
    host.append(heading, label, warning, banner);
    root.prepend(host);

    const renderStatus = (status: HardwareStatus): void => {
        const required = status.detectedTier === "fallback"
            ? `Primary requires ${formatGiB(status.requirements.primaryTotalRamBytes)} total RAM and either an accelerator or ${formatGiB(status.requirements.primaryFreeRamBytes)} free RAM.`
            : `Local AI requires at least ${formatGiB(status.requirements.minimumTotalRamBytes)} total RAM and ${formatGiB(status.requirements.minimumFreeDiskBytes)} free disk.`;
        const detected = `Detected: ${formatGiB(status.totalRamBytes)} total RAM, ${formatGiB(status.freeRamBytes)} free RAM, ${formatGiB(status.freeDiskBytes)} free disk, GPU ${status.gpuBackend ?? "unavailable"}.`;
        const titles: Record<HardwareStatus["reason"], string> = {
            "ok": "Primary active",
            "fallback-active": "Fallback active",
            "below-minimum": "Below minimum",
            "low-disk": "Low disk",
            "probe-failed": "Hardware check unavailable",
        };
        const overrideName = select.value[0].toUpperCase() + select.value.slice(1);
        const overrideProblem = status.overrideRejected
            ? `${overrideName} override was rejected for this hardware configuration.`
            : select.value === "primary" && status.detectedTier !== "primary"
              ? "Primary override is above the detected capability."
              : select.value === "fallback" && status.detectedTier === "disabled"
                ? "Fallback override is below the minimum detected capability."
                : "";
        warning.hidden = overrideProblem.length === 0;
        warning.textContent = warning.hidden ? "" : `${overrideProblem} ${detected} ${required}`;
        warning.dataset.selection = select.value;
        warning.dataset.overrideApplied = String(status.overrideApplied);
        warning.dataset.overrideRejected = String(status.overrideRejected);
        if (status.reason === "ok") {
            banner.hidden = true;
            bannerText.textContent = "";
            return;
        }
        banner.hidden = false;
        banner.dataset.state = status.reason;
        bannerText.textContent = `${titles[status.reason]}. ${detected} ${required}`;
    };
    const checkStatus = async (): Promise<void> => {
        checkAgain.disabled = true;
        try {
            if (!bridge.getS2InferHardwareStatus) throw new Error("Hardware status unavailable");
            renderStatus(await bridge.getS2InferHardwareStatus());
        } catch {
            banner.hidden = false;
            banner.dataset.state = "probe-failed";
            bannerText.textContent = "Hardware check unavailable. Check again later or add a Supervisor endpoint.";
        } finally {
            checkAgain.disabled = false;
        }
    };
    select.addEventListener("change", () => {
        void bridge.setSettingValue(MODEL_TIER_OVERRIDE_SETTING_KEY, validateModelTierOverride(select.value))
            .then(checkStatus)
            .catch(() => {
                warning.hidden = false;
                warning.textContent = "Unable to save hardware tier override";
            });
    });
    checkAgain.addEventListener("click", () => void checkStatus());
    addSupervisor.addEventListener("click", () => {
        const picker = root.querySelector<HTMLElement>(".msa-supervisor-picker");
        const endpoint = picker?.querySelector<HTMLInputElement>('input[name="supervisor-endpoint"]');
        const model = picker?.querySelector<HTMLSelectElement>('select[name="supervisor-model"]');
        if (model) {
            model.value = "custom";
            model.dispatchEvent(new Event("change"));
        }
        picker?.scrollIntoView({ block: "center" });
        endpoint?.focus();
    });
    void bridge.getSettingValue(MODEL_TIER_OVERRIDE_SETTING_KEY)
        .then((value) => { select.value = validateModelTierOverride(value); })
        .catch(() => { select.value = "auto"; })
        .then(checkStatus);
    return { host, select, warning, banner, checkAgain, addSupervisor };
}

export interface SupervisorPickerElements {
    host: HTMLElement;
    select: HTMLSelectElement;
    endpoint: HTMLInputElement;
    chip: HTMLElement;
}

export function createSupervisorPicker(root: ParentNode, bridge: ElectronSettingsBridge): SupervisorPickerElements {
    const host = document.createElement("section");
    host.className = "msa-supervisor-picker";
    host.setAttribute("aria-label", "Supervisor model");

    const heading = document.createElement("h2");
    heading.textContent = "Supervisor model";
    const label = document.createElement("label");
    label.textContent = "Model";
    const select = document.createElement("select");
    select.name = "supervisor-model";
    select.setAttribute("aria-label", "Supervisor model");
    for (const value of ["off", ...SUPERVISOR_MODEL_CHOICES]) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = value === "off" ? "Off" : value === CUSTOM_SUPERVISOR_MODEL ? "Private Endpoint" : value;
        select.append(option);
    }
    label.append(select);

    const endpointLabel = document.createElement("label");
    endpointLabel.textContent = "Private Endpoint";
    const endpoint = document.createElement("input");
    endpoint.type = "url";
    endpoint.name = "supervisor-endpoint";
    endpoint.placeholder = "https://models.example/v1";
    endpoint.autocomplete = "off";
    endpoint.hidden = true;
    endpointLabel.hidden = true;
    endpointLabel.append(endpoint);

    const chip = document.createElement("span");
    chip.className = "msa-supervisor-picker__chip";
    chip.dataset.mode = "off";
    chip.textContent = "Off";
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    status.append("Supervisor: ", chip);
    host.append(heading, label, endpointLabel, status);
    root.append(host);

    const applyMode = (model: string): void => {
        const isOff = model === "off";
        endpoint.hidden = isOff;
        endpointLabel.hidden = isOff;
        chip.dataset.mode = isOff ? "off" : "custom";
        chip.textContent = isOff ? "Off" : "Private Endpoint";
    };

    void Promise.all([
        bridge.getSettingValue(SUPERVISOR_MODEL_SETTING_KEY),
        bridge.getSettingValue(SUPERVISOR_ENDPOINT_SETTING_KEY),
    ])
        .then(([model, savedEndpoint]) => {
            const selected = validateSupervisorModel(model);
            if (selected !== null && ![...select.options].some((option) => option.value === selected)) {
                const option = document.createElement("option");
                option.value = selected;
                option.textContent = selected;
                select.insertBefore(option, select.querySelector(`option[value="${CUSTOM_SUPERVISOR_MODEL}"]`));
            }
            select.value = selected ?? "off";
            endpoint.value = typeof savedEndpoint === "string" ? savedEndpoint : "";
            applyMode(select.value);
        })
        .catch(() => applyMode("off"));

    const persist = async (): Promise<void> => {
        const value = select.value === "off" ? null : validateSupervisorModel(select.value);
        const config = createSupervisorPickerConfig(value ?? "off", endpoint.value);
        try {
            const [previousModel, previousEndpoint] = await Promise.all([
                bridge.getSettingValue(SUPERVISOR_MODEL_SETTING_KEY),
                bridge.getSettingValue(SUPERVISOR_ENDPOINT_SETTING_KEY),
            ]);
            try {
                await bridge.setSettingValue(SUPERVISOR_ENDPOINT_SETTING_KEY, config.endpoint);
                await bridge.setSettingValue(SUPERVISOR_MODEL_SETTING_KEY, config.model ?? null);
                applyMode(select.value);
                status.textContent = "";
                status.append("Supervisor: ", chip);
            } catch {
                try {
                    await bridge.setSettingValue(SUPERVISOR_ENDPOINT_SETTING_KEY, previousEndpoint);
                    await bridge.setSettingValue(SUPERVISOR_MODEL_SETTING_KEY, previousModel);
                } catch {
                    // The primary failure is surfaced below; rollback is best-effort.
                }
                throw new Error("Unable to persist supervisor selection");
            }
        } catch {
            status.textContent = "Unable to save supervisor selection";
        }
    };
    select.addEventListener("change", () => {
        applyMode(select.value);
        if (select.value === "off" || endpoint.value) void persist().catch(() => {});
    });
    endpoint.addEventListener("change", () => {
        if (select.value !== "off") void persist().catch(() => {});
    });

    return { host, select, endpoint, chip };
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
        const bridge = getMsaSettingsBridge();
        if (bridge && !this.api.rootNode.querySelector(".msa-local-ai-settings")) {
            createLocalAiSettings(this.api.rootNode, bridge);
        }
        if (bridge && !this.api.rootNode.querySelector(".msa-supervisor-picker")) {
            createSupervisorPicker(this.api.rootNode, bridge);
        }
    }

    public async getSupervisorPickerConfig(bridge: ElectronSettingsBridge): Promise<SupervisorPickerConfig> {
        if (!this.active) return createSupervisorPickerConfig("off", null);
        try {
            const [model, endpoint] = await Promise.all([
                bridge.getSettingValue(SUPERVISOR_MODEL_SETTING_KEY),
                bridge.getSettingValue(SUPERVISOR_ENDPOINT_SETTING_KEY),
            ]);
            return createSupervisorPickerConfig(model, endpoint);
        } catch {
            return createSupervisorPickerConfig("off", null);
        }
    }

    public async setSupervisorPickerConfig(
        bridge: ElectronSettingsBridge,
        config: SupervisorPickerConfig,
    ): Promise<void> {
        if (!this.active) throw new Error("MSA local switcher is disabled");
        const validated = createSupervisorPickerConfig(config.model ?? "off", config.endpoint);
        const [previousModel, previousEndpoint] = await Promise.all([
            bridge.getSettingValue(SUPERVISOR_MODEL_SETTING_KEY),
            bridge.getSettingValue(SUPERVISOR_ENDPOINT_SETTING_KEY),
        ]);
        try {
            await bridge.setSettingValue(SUPERVISOR_ENDPOINT_SETTING_KEY, validated.endpoint);
            await bridge.setSettingValue(SUPERVISOR_MODEL_SETTING_KEY, validated.model ?? null);
        } catch {
            try {
                await bridge.setSettingValue(SUPERVISOR_ENDPOINT_SETTING_KEY, previousEndpoint);
                await bridge.setSettingValue(SUPERVISOR_MODEL_SETTING_KEY, previousModel);
            } catch {
                // Preserve the safe failure message from the primary persistence attempt.
            }
            throw new Error("Failed to persist supervisor model selection");
        }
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
