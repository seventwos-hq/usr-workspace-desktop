/*
Copyright 2022-2024 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { ipcMain } from "electron";

import * as tray from "./tray.js";
import Store from "./store.js";
import { AutoLaunch, type AutoLaunchState } from "./auto-launch.js";
import { isTrustedAppSender } from "./ipc-sender.js";
import { validateSupervisorEndpoint } from "./s2-infer-bridge.js";
import { isModelTierOverride, type ModelTierOverride } from "./hardware-detect.js";

interface Setting {
    read(): Promise<any>;
    write(value: any): Promise<void>;
    supported?(): boolean; // if undefined, the setting is always supported
}

export const ALLOWED_MSA_MODEL_IDS = ["msa-small-int8", "msa-medium-int8"] as const;
const ALLOWED_MSA_MODEL_ID_SET = new Set<string>(ALLOWED_MSA_MODEL_IDS);
const MSA_MODEL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const RAW_BASE_WEIGHT_EXTENSIONS = [".safetensors", ".gguf", ".bin", ".pt", ".pth", ".ckpt", ".onnx"] as const;

export function validateMsaModelId(value: unknown): string | null {
    if (value === null) {
        return null;
    }
    if (typeof value !== "string") {
        throw new TypeError("Electron.msaModel must be a non-empty string or null");
    }
    const trimmed = value.trim();
    if (
        trimmed.length === 0 ||
        trimmed.length > 256 ||
        [...trimmed].some((char) => char.charCodeAt(0) <= 0x1f || char.charCodeAt(0) === 0x7f)
    ) {
        throw new TypeError("Electron.msaModel must be a non-empty string or null");
    }
    const lower = trimmed.toLowerCase();
    if (RAW_BASE_WEIGHT_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
        throw new TypeError("Raw base model weight filenames are not allowed");
    }
    if (
        trimmed.startsWith(".") ||
        trimmed.includes("..") ||
        trimmed.includes("/") ||
        trimmed.includes("\\") ||
        trimmed.includes("%")
    ) {
        throw new TypeError("Electron.msaModel contains forbidden path or encoding characters");
    }
    if (!MSA_MODEL_ID_RE.test(trimmed) || !ALLOWED_MSA_MODEL_ID_SET.has(trimmed)) {
        throw new TypeError("Electron.msaModel must be an allowlisted MSA model ID or null");
    }
    return trimmed;
}

export const ALLOWED_SUPERVISOR_MODEL_IDS = ["custom"] as const;

export function validateSupervisorModel(value: unknown): string | null {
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
        RAW_BASE_WEIGHT_EXTENSIONS.some((extension) => value.toLowerCase().endsWith(extension))
    ) {
        throw new TypeError("Electron.supervisorModel must be a strict remote model ID, empty, off, or null");
    }
    return value.toLowerCase() === "custom" ? "custom" : value;
}

function validateStoredSupervisorEndpoint(value: unknown): string | null {
    if (value === null || value === "") return null;
    return validateSupervisorEndpoint(value);
}

const Settings: Record<string, Setting> = {
    "Electron.dataSaver": {
        async read(): Promise<boolean> {
            return Store.instance?.get("dataSaver") ?? true;
        },
        async write(value: unknown): Promise<void> {
            if (typeof value !== "boolean") {
                throw new TypeError("Electron.dataSaver must be a boolean");
            }
            if (!value && Store.instance?.get("egressMode") === "strict") {
                throw new Error("Data Saver cannot be disabled in strict egress mode");
            }
            Store.instance?.set("dataSaver", value);
            global.mainWindow?.webContents.send("egress-status", {
                mode: Store.instance?.get("egressMode"),
                status: Store.instance?.get("egressStatus"),
            });
        },
    },
    "Electron.autoLaunch": {
        async read(): Promise<AutoLaunchState> {
            return AutoLaunch.instance.getState();
        },
        async write(value: AutoLaunchState): Promise<void> {
            return AutoLaunch.instance.setState(value);
        },
    },
    "Electron.warnBeforeExit": {
        async read(): Promise<any> {
            return Store.instance?.get("warnBeforeExit");
        },
        async write(value: any): Promise<void> {
            Store.instance?.set("warnBeforeExit", value);
        },
    },
    "Electron.alwaysShowMenuBar": {
        // This isn't relevant on Mac as Menu bars don't live in the app window
        supported(): boolean {
            return process.platform !== "darwin";
        },
        async read(): Promise<any> {
            return !global.mainWindow!.autoHideMenuBar;
        },
        async write(value: any): Promise<void> {
            Store.instance?.set("autoHideMenuBar", !value);
            global.mainWindow!.autoHideMenuBar = !value;
            global.mainWindow!.setMenuBarVisibility(value);
        },
    },
    "Electron.showTrayIcon": {
        // Things other than Mac support tray icons
        supported(): boolean {
            return process.platform !== "darwin";
        },
        async read(): Promise<any> {
            return tray.hasTray();
        },
        async write(value: any): Promise<void> {
            if (value) {
                // Create trayIcon icon
                await tray.create();
            } else {
                tray.destroy();
            }
            Store.instance?.set("minimizeToTray", value);
        },
    },
    "Electron.enableHardwareAcceleration": {
        async read(): Promise<any> {
            return !Store.instance?.get("disableHardwareAcceleration");
        },
        async write(value: any): Promise<void> {
            Store.instance?.set("disableHardwareAcceleration", !value);
        },
    },
    "Electron.enableContentProtection": {
        // Unsupported on Linux https://www.electronjs.org/docs/latest/api/browser-window#winsetcontentprotectionenable-macos-windows
        // Broken on macOS https://github.com/electron/electron/issues/19880
        supported(): boolean {
            return process.platform === "win32";
        },
        async read(): Promise<any> {
            return Store.instance?.get("enableContentProtection");
        },
        async write(value: any): Promise<void> {
            global.mainWindow?.setContentProtection(value);
            Store.instance?.set("enableContentProtection", value);
        },
    },
    "Electron.msaModel": {
        async read(): Promise<string | null> {
            const value = Store.instance?.get("msaModel");
            if (typeof value !== "string" || value.length === 0) return null;
            try {
                return validateMsaModelId(value);
            } catch {
                return null;
            }
        },
        async write(value: unknown): Promise<void> {
            const validated = validateMsaModelId(value);
            Store.instance?.set("msaModel", validated ?? "");
        },
    },
    "Electron.supervisorModel": {
        async read(): Promise<string | null> {
            const value = Store.instance?.get("supervisorModel");
            try {
                return validateSupervisorModel(value);
            } catch {
                return null;
            }
        },
        async write(value: unknown): Promise<void> {
            const validated = validateSupervisorModel(value);
            Store.instance?.set("supervisorModel", validated ?? "");
        },
    },
    "Electron.supervisorEndpoint": {
        async read(): Promise<string | null> {
            const value = Store.instance?.get("supervisorEndpoint");
            try {
                return validateStoredSupervisorEndpoint(value);
            } catch {
                return null;
            }
        },
        async write(value: unknown): Promise<void> {
            const validated = validateStoredSupervisorEndpoint(value);
            Store.instance?.set("supervisorEndpoint", validated ?? "");
        },
    },
    "Electron.modelTierOverride": {
        async read(): Promise<ModelTierOverride> {
            const value = Store.instance?.get("modelTierOverride");
            return isModelTierOverride(value) ? value : "auto";
        },
        async write(value: unknown): Promise<void> {
            if (!isModelTierOverride(value)) {
                throw new TypeError('Electron.modelTierOverride must be "auto", "primary", or "fallback"');
            }
            Store.instance?.set("modelTierOverride", value);
        },
    },
};

ipcMain.handle("getSupportedSettings", async () => {
    const supportedSettings: Record<string, boolean> = {};
    for (const [key, setting] of Object.entries(Settings)) {
        supportedSettings[key] = setting.supported?.() ?? true;
    }
    return supportedSettings;
});
ipcMain.handle("setSettingValue", async (ev, settingName: string, value: any) => {
    if (!isTrustedAppSender(ev)) {
        throw new Error("Invalid IPC sender");
    }
    if (typeof settingName !== "string") {
        throw new TypeError("Invalid setting name");
    }
    const setting = Settings[settingName];
    if (!setting) {
        throw new Error(`Unknown setting: ${settingName}`);
    }
    console.debug(`Writing setting value for: ${settingName} = ${value}`);
    await setting.write(value);
});
ipcMain.handle("getSettingValue", async (_ev, settingName: string) => {
    const setting = Settings[settingName];
    if (!setting) {
        throw new Error(`Unknown setting: ${settingName}`);
    }
    const value = await setting.read();
    console.debug(`Reading setting value for: ${settingName} = ${value}`);
    return value;
});
ipcMain.handle("getEgressMode", async () => {
    const mode = Store.instance?.get("egressMode");
    return mode === "normal" || mode === "warning" || mode === "strict" ? mode : "normal";
});
