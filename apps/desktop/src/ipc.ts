/*
Copyright 2022-2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { app, autoUpdater, desktopCapturer, ipcMain, powerSaveBlocker, TouchBar, nativeImage } from "electron";

import IpcMainEvent = Electron.IpcMainEvent;
import { randomArray } from "./utils.js";
import { consumeDisplayMediaCallback } from "./displayMediaCallback.js";
import Store, { clearData } from "./store.js";
import { getConfig } from "./config.js";
import { SeventwosThemeService } from "./theme-service.js";
import { STOCK_THEME } from "./theme-schema.js";
import { getBuildConfig } from "./build-config.js";
import { getAccessToken } from "./media-auth.js";
import { FeedbackBroker } from "./feedback.js";
import {
    dispatchS2InferRequest,
    dispatchModelUpdate,
    sanitizeLocalInferenceError,
    type LocalInferenceRequest,
} from "./s2-infer-bridge.js";
import { getWhisperService } from "./whisper.js";
import { trustedFactCheckUrl, validateFactCheckItem, verifyFactCheckItem } from "./factcheck.js";
import { detectHardwareProbe, isModelTierOverride } from "./hardware-detect.js";

let themeService: SeventwosThemeService | undefined;
function getThemeService(): SeventwosThemeService {
    themeService ??= new SeventwosThemeService({
        serverUrl: getBuildConfig().themeServerUrl,
        userDataPath: app.getPath("userData"),
    });
    return themeService;
}
let focusHandlerAttached = false;
ipcMain.on("loudNotification", function (): void {
    if (process.platform === "win32" || process.platform === "linux") {
        if (global.mainWindow && !global.mainWindow.isFocused() && !focusHandlerAttached) {
            global.mainWindow.flashFrame(true);
            global.mainWindow.once("focus", () => {
                global.mainWindow?.flashFrame(false);
                focusHandlerAttached = false;
            });
            focusHandlerAttached = true;
        }
    }
});

let powerSaveBlockerId: number | null = null;
ipcMain.on("app_onAction", function (_ev: IpcMainEvent, payload) {
    switch (payload.action) {
        case "call_state": {
            if (powerSaveBlockerId !== null && powerSaveBlocker.isStarted(powerSaveBlockerId)) {
                if (payload.state === "ended") {
                    powerSaveBlocker.stop(powerSaveBlockerId);
                    powerSaveBlockerId = null;
                }
            } else {
                if (powerSaveBlockerId === null && payload.state === "connected") {
                    powerSaveBlockerId = powerSaveBlocker.start("prevent-display-sleep");
                }
            }
            break;
        }
    }
});

ipcMain.on("ipcCall", async function (_ev: IpcMainEvent, payload) {
    const store = Store.instance;
    if (!global.mainWindow || !store) return;

    const args = payload.args || [];
    let ret: any;
    let error: string | { message: string; name?: string } | undefined;

    switch (payload.name) {
        case "getUpdateFeedUrl":
            ret = autoUpdater.getFeedURL();
            break;
        case "setLanguage":
            global.appLocalization.setAppLocale(args[0]);
            break;
        case "getAppVersion":
            ret = app.getVersion();
            break;
        case "focusWindow":
            if (global.mainWindow.isMinimized()) {
                global.mainWindow.restore();
            } else {
                global.mainWindow.show();
                global.mainWindow.focus();
            }
            break;

        case "navigateBack":
            if (global.mainWindow.webContents.canGoBack()) {
                global.mainWindow.webContents.goBack();
            }
            break;
        case "navigateForward":
            if (global.mainWindow.webContents.canGoForward()) {
                global.mainWindow.webContents.goForward();
            }
            break;
        case "setSpellCheckEnabled":
            if (typeof args[0] !== "boolean") return;

            global.mainWindow.webContents.session.setSpellCheckerEnabled(args[0]);
            store.set("spellCheckerEnabled", args[0]);
            break;

        case "getSpellCheckEnabled":
            ret = store.get("spellCheckerEnabled");
            break;

        case "setSpellCheckLanguages":
            try {
                global.mainWindow.webContents.session.setSpellCheckerLanguages(args[0]);
            } catch (er) {
                console.log("There were problems setting the spellcheck languages", er);
            }
            break;

        case "getSpellCheckLanguages":
            ret = global.mainWindow.webContents.session.getSpellCheckerLanguages();
            break;
        case "getAvailableSpellCheckLanguages":
            ret = global.mainWindow.webContents.session.availableSpellCheckerLanguages;
            break;

        case "getPickleKey":
            try {
                ret = (await store.getSecret(`${args[0]}|${args[1]}`)) ?? null;
            } catch (e) {
                // An error is thrown if we can't initialise safeStorage, or if a stored secret exists
                // but can't be decrypted this launch (SafeStorageDecryptionError, e.g. the OS keychain
                // is temporarily unavailable). Report this to the renderer as an error rather than as
                // an absent pickle key: the two need very different handling. An absent key means a
                // new one can safely be created, whereas here we must NOT destroy the existing secret
                // (see createPickleKey below) and the read may well succeed if retried once the
                // keychain is readable again. See element-web#32521 / #32715.
                console.error("Failed to get pickle key", e);
                error = {
                    name: e instanceof Error ? e.name : "Error",
                    message: e instanceof Error ? e.message : String(e),
                };
            }
            break;

        case "createPickleKey":
            try {
                // Never overwrite a pickle key that already exists but is currently undecryptable.
                // Overwriting it with a freshly-generated key would turn a transient keychain failure
                // into permanent session and encryption-key loss. Preserve it so the existing session
                // can be restored on a later launch once the keychain is readable again.
                if (await store.isSecretUndecryptable(`${args[0]}|${args[1]}`)) {
                    console.warn("Refusing to overwrite an existing undecryptable pickle key; preserving it");
                    ret = null;
                } else {
                    const pickleKey = await randomArray(32);
                    await store.setSecret(`${args[0]}|${args[1]}`, pickleKey);
                    ret = pickleKey;
                }
            } catch (e) {
                console.error("Failed to create pickle key", e);
                ret = null;
            }
            break;

        case "destroyPickleKey":
            try {
                await store.deleteSecret(`${args[0]}|${args[1]}`);
            } catch (e) {
                console.error("Failed to destroy pickle key", e);
            }
            break;
        case "getDesktopCapturerSources":
            try {
                ret = (await desktopCapturer.getSources(args[0])).map((source) => ({
                    id: source.id,
                    name: source.name,
                    thumbnailURL: source.thumbnail.toDataURL(),
                }));
            } catch (e) {
                console.error("Failed to get desktop capturer sources", e);
                ret = [];
            }
            break;
        case "callDisplayMediaCallback":
            consumeDisplayMediaCallback()?.({ video: args[0] });
            ret = null;
            break;

        case "clearStorage":
            await getThemeService()
                .logout()
                .catch((error) => console.error("Failed to log out theme service", error));
            await clearData(global.mainWindow.webContents.session);
            ret = null;
            break;

        case "breadcrumbs": {
            if (process.platform === "darwin") {
                const { TouchBarPopover, TouchBarButton } = TouchBar;

                const recentsBar = new TouchBar({
                    items: args[0].map((r: { roomId: string; avatarUrl: string | null; initial: string }) => {
                        const defaultColors = ["#0DBD8B", "#368bd6", "#ac3ba8"];
                        let total = 0;
                        for (let i = 0; i < r.roomId.length; ++i) {
                            total += r.roomId.charCodeAt(i);
                        }

                        const button = new TouchBarButton({
                            label: r.initial,
                            backgroundColor: defaultColors[total % defaultColors.length],
                            click: (): void => {
                                void global.mainWindow?.loadURL(`vector://vector/webapp/#/room/${r.roomId}`);
                            },
                        });
                        if (r.avatarUrl) {
                            void global.mainWindow?.webContents.session
                                .fetch(r.avatarUrl)
                                .then((resp) => {
                                    if (!resp.ok) return;
                                    return resp.arrayBuffer();
                                })
                                .then((arrayBuffer) => {
                                    if (!arrayBuffer) return;
                                    const buffer = Buffer.from(arrayBuffer);
                                    button.icon = nativeImage.createFromBuffer(buffer);
                                    button.label = "";
                                    button.backgroundColor = "";
                                });
                        }
                        return button;
                    }),
                });

                const touchBar = new TouchBar({
                    items: [
                        new TouchBarPopover({
                            label: "Recents",
                            showCloseButton: true,
                            items: recentsBar,
                        }),
                    ],
                });
                global.mainWindow.setTouchBar(touchBar);
            }
            break;
        }

        default:
            global.mainWindow.webContents.send("ipcReply", {
                id: payload.id,
                error: "Unknown IPC Call: " + payload.name,
            });
            return;
    }

    global.mainWindow?.webContents.send("ipcReply", {
        id: payload.id,
        reply: ret,
        error,
    });
});

ipcMain.handle("getConfig", getConfig);

ipcMain.handle("factCheck:verifyItem", async (ev, raw: unknown) => {
    if (!isThemeIpcSender(ev.sender) || !isAppFrameUrl(ev.senderFrame?.url ?? "")) {
        throw new Error("Invalid IPC sender");
    }
    const item = validateFactCheckItem(raw);
    if (!item || !trustedFactCheckUrl(item.canonical_url)) throw new TypeError("fact-check:invalid-request");
    return verifyFactCheckItem(item);
});

const feedbackBroker = new FeedbackBroker();
function isAppFrameUrl(url: string): boolean {
    try {
        const parsed = new URL(url);
        return parsed.protocol === "vector:" && parsed.host === "vector" && parsed.pathname === "/webapp/";
    } catch {
        return false;
    }
}

ipcMain.handle("submitFeedback", async (ev, input: unknown) => {
    if (!isThemeIpcSender(ev.sender) || !isAppFrameUrl(ev.senderFrame?.url ?? "")) {
        return { ok: false, error: "invalid", message: "Untrusted sender." };
    }
    const includeSystemDetails =
        typeof input === "object" && input !== null && "includeSystemDetails" in input
            ? input.includeSystemDetails === true
            : true;
    return feedbackBroker.submit(
        input,
        includeSystemDetails ? { appVersion: app.getVersion(), platform: process.platform } : {},
    );
});

function getTrustedWhisperService(ev: Electron.IpcMainInvokeEvent): ReturnType<typeof getWhisperService> {
    if (!isThemeIpcSender(ev.sender) || !isAppFrameUrl(ev.senderFrame?.url ?? "")) {
        throw new Error("Invalid IPC sender");
    }
    return getWhisperService((progress) => global.mainWindow?.webContents.send("whisper:progress", progress));
}

// The renderer is a lower-trust context: reject an oversized or wrongly-typed audio payload at
// the IPC boundary, before whisper.transcribe() (or wavBytes()) ever touches it. Structured-clone
// already materialised the buffer, but refusing here stops it entering the WAV parser / temp file.
const MAX_WHISPER_AUDIO_BYTES = 25 * 1024 * 1024;
function assertWhisperAudio(input: unknown): asserts input is ArrayBuffer | Uint8Array {
    let byteLength: number;
    if (input instanceof ArrayBuffer) {
        byteLength = input.byteLength;
    } else if (input instanceof Uint8Array) {
        byteLength = input.byteLength;
    } else {
        // Reject DataView and non-Uint8 typed arrays: only a plain Uint8Array view is accepted.
        throw new Error("Audio must be a WAV file");
    }
    if (byteLength === 0 || byteLength > MAX_WHISPER_AUDIO_BYTES) {
        throw new Error("Audio must be a WAV file");
    }
}

ipcMain.handle("whisper:getStatus", (ev) => getTrustedWhisperService(ev).getStatus());
ipcMain.handle("whisper:ensureModel", (ev) => getTrustedWhisperService(ev).ensureModel());
ipcMain.handle("whisper:transcribe", (ev, input: unknown) => {
    const whisper = getTrustedWhisperService(ev);
    assertWhisperAudio(input);
    return whisper.transcribe(input);
});
ipcMain.handle("whisper:cancel", (ev) => getTrustedWhisperService(ev).cancel());
ipcMain.handle("whisper:deleteModel", (ev) => getTrustedWhisperService(ev).deleteModel());

ipcMain.handle("s2Infer:hardwareStatus", async (ev) => {
    if (!isThemeIpcSender(ev.sender) || !isAppFrameUrl(ev.senderFrame?.url ?? "")) {
        throw new Error("Invalid IPC sender");
    }
    const storedOverride = Store.instance?.get("modelTierOverride");
    const override = isModelTierOverride(storedOverride) ? storedOverride : "auto";
    return detectHardwareProbe(app.getPath("userData"), override);
});

ipcMain.handle("localInference", async (ev, request: unknown) => {
    if (!isThemeIpcSender(ev.sender) || !isAppFrameUrl(ev.senderFrame?.url ?? "")) {
        throw new Error("Invalid IPC sender");
    }
    if (!request || typeof request !== "object" || Array.isArray(request)) {
        throw new Error("local-inference:invalid-request");
    }
    try {
        const config = getConfig();
        const persistedEndpoint = Store.instance?.get("supervisorEndpoint");
        const supervisorEndpoint =
            typeof persistedEndpoint === "string" && persistedEndpoint.length > 0
                ? persistedEndpoint
                : config.supervisorEndpoint;
        return await dispatchS2InferRequest(
            app.getPath("userData"),
            request as LocalInferenceRequest,
            config,
            supervisorEndpoint,
        );
    } catch (err) {
        throw sanitizeLocalInferenceError(err);
    }
});

ipcMain.handle("s2Infer:dispatch", async (ev, request: unknown) => {
    if (!isThemeIpcSender(ev.sender) || !isAppFrameUrl(ev.senderFrame?.url ?? "")) {
        throw new Error("Invalid IPC sender");
    }
    if (!request || typeof request !== "object" || Array.isArray(request)) {
        throw new Error("local-inference:invalid-request");
    }
    const candidate = request as Record<string, unknown>;
    const validAction =
        (candidate.action === "request" && typeof candidate.method === "string") ||
        candidate.action === "status" ||
        candidate.action === "cancel";
    if (!validAction) {
        throw new Error("local-inference:invalid-request");
    }
    if (candidate.action === "request") {
        const method = candidate.method as string;
        if (
            !["bridge.ping", "models.list", "models.update", "cache.status", "cache.verify", "cache.install"].includes(
                method,
            )
        ) {
            throw new Error("local-inference:invalid-request");
        }
    }
    try {
        if (candidate.method === "models.update") {
            const params = candidate.params;
            if (!params || typeof params !== "object" || Array.isArray(params) || Object.keys(params).length !== 1) {
                throw new Error("local-inference:invalid-request");
            }
            return await dispatchModelUpdate(
                app.getPath("userData"),
                (params as Record<string, unknown>).manifest,
                getConfig(),
            );
        }
        const config = getConfig();
        const persistedEndpoint = Store.instance?.get("supervisorEndpoint");
        const supervisorEndpoint =
            typeof persistedEndpoint === "string" && persistedEndpoint.length > 0
                ? persistedEndpoint
                : config.supervisorEndpoint;
        return await dispatchS2InferRequest(
            app.getPath("userData"),
            request as LocalInferenceRequest,
            config,
            supervisorEndpoint,
        );
    } catch (err) {
        throw sanitizeLocalInferenceError(err);
    }
});

const initialisePromiseWithResolvers = Promise.withResolvers<void>();
export const initialisePromise = initialisePromiseWithResolvers.promise;

ipcMain.once("initialise", () => {
    initialisePromiseWithResolvers.resolve();
});

export function isThemeIpcSender(sender: Electron.WebContents): boolean {
    return sender === global.mainWindow?.webContents;
}

ipcMain.on("requestThemeLogin", async (event) => {
    if (!isThemeIpcSender(event.sender) || !global.mainWindow) return;
    await notifyThemeLogin(await getAccessToken(global.mainWindow));
});

ipcMain.handle("themeLogin", async (event, sessionKey: unknown) => {
    if (!isThemeIpcSender(event.sender)) throw new Error("Invalid IPC sender");
    if (!isSessionKey(sessionKey)) throw new TypeError("Invalid session key");
    await getThemeService().login(sessionKey);
});

ipcMain.handle("getVerifiedTheme", async (event) => {
    if (!isThemeIpcSender(event.sender)) throw new Error("Invalid IPC sender");
    const theme = await getThemeService().getVerifiedTheme();
    return theme.schemaVersion === STOCK_THEME.schemaVersion && theme.name === STOCK_THEME.name ? undefined : theme;
});

export function isSessionKey(value: unknown): value is string {
    return (
        typeof value === "string" && value.length > 0 && value.length <= 8192 && value.trim().length === value.length
    );
}

export async function notifyThemeLogin(sessionKey: unknown): Promise<void> {
    if (!isSessionKey(sessionKey)) return;
    await getThemeService()
        .login(sessionKey)
        .catch((error) => console.error("Failed to log in theme service", error));
}
