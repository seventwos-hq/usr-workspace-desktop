/// <reference lib="dom" />
/*
Copyright 2024 New Vector Ltd.
Copyright 2018, 2019 , 2021 New Vector Ltd

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

// This file is compiled to CommonJS rather than ESM otherwise the browser chokes on the import statement.

import { ipcRenderer, contextBridge, type IpcRendererEvent } from "electron";
import type { ConfigOptions } from "./config.js" with { "resolution-mode": "import" };
import type { LocalInferenceRequest, LocalInferenceStatus } from "./local-inference-bridge.js" with {
    "resolution-mode": "import",
};
import type { HardwareStatus } from "./hardware-detect.js" with { "resolution-mode": "import" };
import type { WhisperProgress, WhisperStatus } from "./whisper.js" with { "resolution-mode": "import" };
import type { FactCheckItem, FactCheckVerdict } from "./factcheck.js" with { "resolution-mode": "import" };
import { installDataSaverPolicy, type DataSaverPolicyInput } from "./data-saver-policy.cjs";

// Expose only expected IPC wrapper APIs to the renderer process to avoid
// handing out generalised messaging access.

const CHANNELS = [
    "app_onAction",
    "before-quit",
    "check_updates",
    "install_update",
    "ipcCall",
    "ipcReply",
    "loudNotification",
    "preferences",
    "seshat",
    "seshatReply",
    "setBadgeCount",
    "update-downloaded",
    "userDownloadCompleted",
    "userDownloadAction",
    "openDesktopCapturerSourcePicker",
    "userAccessToken",
    "homeserverUrl",
    "serverSupportedVersions",
    "showToast",
    "whisper:getStatus",
    "whisper:ensureModel",
    "whisper:transcribe",
    "whisper:cancel",
    "whisper:deleteModel",
    "whisper:progress",
    "s2Infer:hardwareStatus",
    "factCheck:verifyItem",
];

type PolicyListener = (input: Partial<DataSaverPolicyInput>) => void;
type EgressStatusListener = (state: { mode?: "normal" | "warning" | "strict"; status?: unknown }) => void;
const policyListeners = new Set<PolicyListener>();
const egressStatusListeners = new Set<EgressStatusListener>();

function parseEgressPayload(value: unknown): { mode?: "normal" | "warning" | "strict"; status?: unknown } {
    const candidate =
        value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    const mode =
        candidate.mode === "normal" || candidate.mode === "warning" || candidate.mode === "strict"
            ? candidate.mode
            : undefined;
    return { mode, status: candidate.status };
}

window.addEventListener("DOMContentLoaded", () => {
    installDataSaverPolicy(
        async () => {
            const [enabled, mode] = await Promise.all([
                ipcRenderer.invoke("getSettingValue", "Electron.dataSaver"),
                ipcRenderer.invoke("getEgressMode").catch(() => undefined),
            ]);
            const validMode = mode === "normal" || mode === "warning" || mode === "strict" ? mode : undefined;
            return { enabled: enabled !== false, mode: validMode };
        },
        (listener) => {
            policyListeners.add(listener);
            return () => {
                policyListeners.delete(listener);
            };
        },
    );
});

ipcRenderer.on("egress-status", (_event, value: unknown) => {
    const parsed = parseEgressPayload(value);
    for (const listener of egressStatusListeners) {
        try {
            listener(parsed);
        } catch {
            // ignore renderer listener errors
        }
    }
    void ipcRenderer
        .invoke("getSettingValue", "Electron.dataSaver")
        .then((enabled: unknown) => {
            const update: Partial<DataSaverPolicyInput> = {
                enabled: enabled !== false,
                ...(parsed.mode ? { mode: parsed.mode } : {}),
            };
            for (const listener of policyListeners) {
                listener(update);
            }
        })
        .catch(() => undefined);
});

contextBridge.exposeInMainWorld("electron", {
    on(channel: string, listener: (event: IpcRendererEvent, ...args: any[]) => void): void {
        if (!CHANNELS.includes(channel)) {
            console.error(`Unknown IPC channel ${channel} ignored`);
            return;
        }
        ipcRenderer.on(channel, (event, ...args) => {
            listener(event, ...args);
            if (channel === "userAccessToken" && typeof args[0] === "string" && args[0].length > 0) {
                void ipcRenderer.invoke("themeLogin", args[0]);
            }
        });
    },
    send(channel: string, ...args: any[]): void {
        if (!CHANNELS.includes(channel)) {
            console.error(`Unknown IPC channel ${channel} ignored`);
            return;
        }
        ipcRenderer.send(channel, ...args);
    },

    async initialise(): Promise<{
        protocol: string;
        sessionId: string;
        config: ConfigOptions;
        supportedSettings: Record<string, boolean>;
        /**
         * Do we need to render badge overlays for new notifications?
         */
        supportsBadgeOverlay: boolean;
    }> {
        ipcRenderer.emit("initialise");
        ipcRenderer.send("requestThemeLogin");
        const [{ protocol, sessionId }, config, supportedSettings] = await Promise.all([
            ipcRenderer.invoke("getProtocol"),
            ipcRenderer.invoke("getConfig"),
            ipcRenderer.invoke("getSupportedSettings"),
        ]);
        return { protocol, sessionId, config, supportedSettings, supportsBadgeOverlay: process.platform === "win32" };
    },

    factCheck: {
        verifyItem: (item: FactCheckItem): Promise<FactCheckVerdict> =>
            ipcRenderer.invoke("factCheck:verifyItem", item),
    },

    async localInference(request: LocalInferenceRequest): Promise<unknown> {
        return ipcRenderer.invoke("localInference", request);
    },
    async localInferenceStatus(): Promise<LocalInferenceStatus> {
        return ipcRenderer.invoke("localInference", { action: "status" });
    },
    async cancelLocalInference(): Promise<void> {
        await ipcRenderer.invoke("localInference", { action: "cancel" });
    },

    whisper: {
        getStatus: (): Promise<WhisperStatus> => ipcRenderer.invoke("whisper:getStatus"),
        ensureModel: (): Promise<void> => ipcRenderer.invoke("whisper:ensureModel"),
        transcribe: (wav: ArrayBuffer | Uint8Array): Promise<{ text: string }> =>
            ipcRenderer.invoke("whisper:transcribe", wav),
        cancel: (): Promise<void> => ipcRenderer.invoke("whisper:cancel"),
        deleteModel: (): Promise<void> => ipcRenderer.invoke("whisper:deleteModel"),
        onProgress: (listener: (progress: WhisperProgress) => void): (() => void) => {
            const wrapped = (_event: IpcRendererEvent, progress: WhisperProgress): void => listener(progress);
            ipcRenderer.on("whisper:progress", wrapped);
            return () => ipcRenderer.removeListener("whisper:progress", wrapped);
        },
    },

    async getS2InferHardwareStatus(): Promise<HardwareStatus> {
        return ipcRenderer.invoke("s2Infer:hardwareStatus");
    },

    async getVerifiedTheme(sessionKey?: string): Promise<unknown> {
        return ipcRenderer.invoke("getVerifiedTheme", sessionKey);
    },

    async themeLogin(sessionKey: string): Promise<void> {
        return ipcRenderer.invoke("themeLogin", sessionKey);
    },

    async setSettingValue(settingName: string, value: any): Promise<void> {
        return ipcRenderer.invoke("setSettingValue", settingName, value);
    },
    async submitFeedback(input: {
        category: string;
        title: string;
        body: string;
        includeSystemDetails?: boolean;
    }): Promise<unknown> {
        return ipcRenderer.invoke("submitFeedback", input);
    },
    async getSettingValue(settingName: string): Promise<any> {
        return ipcRenderer.invoke("getSettingValue", settingName);
    },
    onEgressStatus(listener: EgressStatusListener): () => void {
        if (typeof listener !== "function") {
            throw new TypeError("listener must be a function");
        }
        egressStatusListeners.add(listener);
        return () => {
            egressStatusListeners.delete(listener);
        };
    },
});
