/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { readFileSync } from "node:fs";
import { expect, describe, it, beforeEach, afterEach, vi } from "vitest";
import { desktopCapturer, nativeImage, TouchBar } from "electron";

import { getConfig } from "./config.js";
import { consumeDisplayMediaCallback } from "./displayMediaCallback.js";
import { clearData } from "./store.js";

const { ipcHandlers, mockStore, mockThemeService, send, randomArray, whisperService, factCheckVerify, exposedBridge, ipcInvoke, ipcSend, dispatchS2Infer } = vi.hoisted(() => ({
    ipcHandlers: {} as Record<string, (...args: unknown[]) => unknown>,
    factCheckVerify: vi.fn(),
    exposedBridge: {} as Record<string, unknown>,
    ipcInvoke: vi.fn(),
    ipcSend: vi.fn(),
    dispatchS2Infer: vi.fn(),
    mockStore: {
        isSecretUndecryptable: vi.fn<(key: string) => Promise<boolean>>(),
        setSecret: vi.fn<(key: string, secret: string) => Promise<void>>(),
        getSecret: vi.fn<(key: string) => Promise<string | undefined>>(),
        deleteSecret: vi.fn<(key: string) => Promise<void>>(),
        set: vi.fn<(key: string, value: unknown) => void>(),
        get: vi.fn<(key: string) => unknown>(),
    },
    mockThemeService: {
        login: vi.fn<(sessionKey?: string) => Promise<void>>(),
        logout: vi.fn<() => Promise<void>>(),
        getVerifiedTheme: vi.fn<() => Promise<unknown>>(),
    },
    send: vi.fn(),
    randomArray: vi.fn<(len: number) => Promise<string>>(),
    whisperService: {
        getStatus: vi.fn(),
        ensureModel: vi.fn(),
        transcribe: vi.fn(),
        cancel: vi.fn(),
        deleteModel: vi.fn(),
    },
}));

vi.mock("electron", () => ({
    contextBridge: { exposeInMainWorld: vi.fn((_name: string, bridge: Record<string, unknown>) => Object.assign(exposedBridge, bridge)) },
    ipcRenderer: { invoke: ipcInvoke, send: ipcSend, on: vi.fn(), emit: vi.fn(), removeListener: vi.fn() },
    app: { getVersion: vi.fn(() => "1.0.0"), getPath: vi.fn(() => "/tmp/theme-test") },
    autoUpdater: { getFeedURL: vi.fn() },
    desktopCapturer: { getSources: vi.fn() },
    ipcMain: {
        on: vi.fn((channel: string, cb: (...a: unknown[]) => unknown) => {
            ipcHandlers[channel] = cb;
        }),
        once: vi.fn((channel: string, cb: (...a: unknown[]) => unknown) => {
            ipcHandlers[channel] = cb;
        }),
        handle: vi.fn((channel: string, cb: (...a: unknown[]) => unknown) => {
            ipcHandlers[channel] = cb;
        }),
    },
    powerSaveBlocker: { isStarted: vi.fn(), start: vi.fn(), stop: vi.fn() },
    TouchBar: class {
        static TouchBarPopover = class {};
        static TouchBarButton = vi.fn(function () {});
    },
    nativeImage: { createFromBuffer: vi.fn() },
}));

vi.mock("./store.js", () => ({
    default: { instance: mockStore },
    clearData: vi.fn(),
    SafeStorageDecryptionError: class SafeStorageDecryptionError extends Error {
        public override name = "SafeStorageDecryptionError";
    },
}));
vi.mock("./utils.js", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./utils.js")>()),
    randomArray,
}));
vi.mock("./theme-service.js", () => ({
    SeventwosThemeService: class {
        public login = mockThemeService.login;
        public logout = mockThemeService.logout;
        public getVerifiedTheme = mockThemeService.getVerifiedTheme;
    },
}));
vi.mock("./displayMediaCallback.js", () => ({
    consumeDisplayMediaCallback: vi.fn(),
}));
vi.mock("./config.js");
vi.mock("./s2-infer-bridge.js", async (importOriginal) => {
    const original = await importOriginal<typeof import("./s2-infer-bridge.js")>();
    dispatchS2Infer.mockImplementation(original.dispatchS2InferRequest);
    return {
        ...original,
        dispatchS2InferRequest: dispatchS2Infer,
    };
});
vi.mock("./whisper.js", () => ({
    getWhisperService: () => whisperService,
    stopWhisperService: vi.fn(),
}));
vi.mock("./factcheck.js", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./factcheck.js")>()),
    verifyFactCheckItem: factCheckVerify,
}));

await import("./ipc.js");

const ARGS = ["@alice:example.org", "DEVICEID"];

async function callIpc(name: string, id = 1, args: unknown[] = ARGS): Promise<void> {
    await ipcHandlers["ipcCall"]({}, { id, name, args });
}

describe("ipc pickle key handling", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        randomArray.mockResolvedValue("GENERATEDKEY");
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: { send } };
    });

    describe("createPickleKey", () => {
        it("refuses to overwrite an existing but undecryptable pickle key", async () => {
            mockStore.isSecretUndecryptable.mockResolvedValue(true);

            await callIpc("createPickleKey", 7);

            expect(mockStore.setSecret).not.toHaveBeenCalled();
            expect(send).toHaveBeenCalledWith("ipcReply", { id: 7, reply: null });
        });

        it("creates and stores a new pickle key when none is present", async () => {
            mockStore.isSecretUndecryptable.mockResolvedValue(false);

            await callIpc("createPickleKey", 8);

            expect(mockStore.setSecret).toHaveBeenCalledWith("@alice:example.org|DEVICEID", "GENERATEDKEY");
            expect(send).toHaveBeenCalledWith("ipcReply", { id: 8, reply: "GENERATEDKEY" });
        });
    });

    describe("getPickleKey", () => {
        beforeEach(() => {
            vi.spyOn(console, "error").mockImplementation(() => {});
        });

        afterEach(() => {
            vi.mocked(console.error).mockRestore();
        });

        it("returns the stored pickle key", async () => {
            mockStore.getSecret.mockResolvedValue("STOREDKEY");

            await callIpc("getPickleKey", 9);

            expect(send).toHaveBeenCalledWith("ipcReply", { id: 9, reply: "STOREDKEY" });
        });

        it("returns null when no pickle key is stored", async () => {
            mockStore.getSecret.mockResolvedValue(undefined);

            await callIpc("getPickleKey", 10);

            expect(send).toHaveBeenCalledWith("ipcReply", { id: 10, reply: null });
        });

        it("replies with an error, rather than null, when getSecret throws", async () => {
            mockStore.getSecret.mockRejectedValue(new Error("safeStorage unavailable"));

            await callIpc("getPickleKey", 11);

            expect(send).toHaveBeenCalledWith("ipcReply", {
                id: 11,
                error: { name: "Error", message: "safeStorage unavailable" },
            });
        });

        it("replies with an error when the secret is present but cannot be decrypted", async () => {
            const { SafeStorageDecryptionError } = await import("./store.js");
            mockStore.getSecret.mockRejectedValue(
                new SafeStorageDecryptionError("Failed to decrypt safeStorage secret"),
            );

            await callIpc("getPickleKey", 12);

            expect(send).toHaveBeenCalledWith("ipcReply", {
                id: 12,
                error: {
                    name: "SafeStorageDecryptionError",
                    message: "Failed to decrypt safeStorage secret",
                },
            });
        });
    });
});

describe("submitFeedback IPC trust", () => {
    const input = { category: "bug", title: "A bug", body: "Details" };

    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("rejects a trusted webContents sender when the invoking frame is outside the app origin", async () => {
        const trusted = { send };
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: trusted };

        await expect(
            ipcHandlers["submitFeedback"](
                { sender: trusted, senderFrame: { url: "https://attacker.example/" } },
                input,
            ),
        ).resolves.toMatchObject({ ok: false, error: "invalid" });
    });

    it("preserves feedback from the trusted app frame", async () => {
        const trusted = { send };
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: trusted };

        await expect(
            ipcHandlers["submitFeedback"](
                { sender: trusted, senderFrame: { url: "vector://vector/webapp/#/feedback" } },
                input,
            ),
        ).resolves.toMatchObject({ ok: false, error: "unavailable" });
    });

    it("rejects an untrusted sender even when it invokes from the app origin", async () => {
        const trusted = { send };
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: trusted };

        await expect(
            ipcHandlers["submitFeedback"]({ sender: {}, senderFrame: { url: "vector://vector/webapp/" } }, input),
        ).resolves.toMatchObject({ ok: false, error: "invalid" });
    });
});

describe("getConfig", () => {
    it("should call config.getConfig and return the value", async () => {
        const config = { brand: "BRAND", help_url: "HELP_URL", web_base_url: "WEB_BASE_URL" };
        vi.mocked(getConfig).mockReturnValue(config);

        const handler = ipcHandlers["getConfig"];
        expect(handler).toBeDefined();

        expect(handler({})).toStrictEqual(config);
        expect(getConfig).toHaveBeenCalled();
    });
});

describe("ipcCall: getDesktopCapturerSources", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(desktopCapturer.getSources).mockReset();
        vi.spyOn(console, "error").mockImplementation(() => {});
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: { send } };
    });

    afterEach(() => {
        vi.mocked(console.error).mockRestore();
    });

    it("maps the native sources to id/name/thumbnailURL", async () => {
        vi.mocked(desktopCapturer.getSources).mockResolvedValue([
            { id: "screen:1", name: "Screen 1", thumbnail: { toDataURL: (): string => "data:thumb" } },
        ] as never);

        await callIpc("getDesktopCapturerSources", 11, [{ types: ["screen"] }]);

        expect(send).toHaveBeenCalledWith("ipcReply", {
            id: 11,
            reply: [{ id: "screen:1", name: "Screen 1", thumbnailURL: "data:thumb" }],
        });
    });

    it("replies with an empty list rather than leaving the picker awaiting when getSources rejects", async () => {
        vi.mocked(desktopCapturer.getSources).mockRejectedValue(new Error("native failure"));

        await callIpc("getDesktopCapturerSources", 12, [{}]);

        expect(send).toHaveBeenCalledWith("ipcReply", { id: 12, reply: [] });
    });
});

describe("verified theme IPC sender", () => {
    it("requests a renderer login token from the trusted window and logs in", async () => {
        const trusted = { send };
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: trusted };
        mockThemeService.login.mockResolvedValueOnce();

        const request = ipcHandlers["requestThemeLogin"]({ sender: trusted });

        expect(send).toHaveBeenCalledWith("userAccessToken");
        ipcHandlers["userAccessToken"]({ sender: trusted }, "session-a");
        await request;
        expect(mockThemeService.login).toHaveBeenCalledExactlyOnceWith("session-a");

        send.mockClear();
        ipcHandlers["requestThemeLogin"]({ sender: {} });
        expect(send).not.toHaveBeenCalled();
    });

    it("accepts only the main window webContents sender", async () => {
        const trusted = { send };
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: trusted };
        mockThemeService.getVerifiedTheme.mockResolvedValue("theme");

        await expect(ipcHandlers["getVerifiedTheme"]({ sender: trusted })).resolves.toBe("theme");
        expect(mockThemeService.login).not.toHaveBeenCalled();
        await expect(ipcHandlers["getVerifiedTheme"]({ sender: trusted }, "session-a")).resolves.toBe("theme");
        expect(mockThemeService.login).not.toHaveBeenCalled();
        await expect(ipcHandlers["themeLogin"]({ sender: trusted }, 7)).rejects.toThrow("Invalid session key");
        mockThemeService.login.mockRejectedValueOnce(new Error("offline"));
        const { notifyThemeLogin } = await import("./ipc.js");
        await expect(notifyThemeLogin("session-b")).resolves.toBeUndefined();
        await expect(ipcHandlers["getVerifiedTheme"]({ sender: trusted }, " token ")).resolves.toBe("theme");
        await expect(ipcHandlers["getVerifiedTheme"]({ sender: {} })).rejects.toThrow("Invalid IPC sender");
        expect(mockThemeService.getVerifiedTheme).toHaveBeenCalledTimes(3);
    });
});

describe("ipcCall: clearStorage", () => {
    const session = { flushStorageData: vi.fn(), clearStorageData: vi.fn() };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(clearData).mockReset();
        mockThemeService.logout.mockResolvedValue();
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: { send, session } };
    });

    it("still clears browser storage when theme logout fails", async () => {
        mockThemeService.logout.mockRejectedValueOnce(new Error("cache delete failed"));
        await callIpc("clearStorage", 16, []);

        expect(clearData).toHaveBeenCalledExactlyOnceWith(session);
        expect(send).toHaveBeenCalledWith("ipcReply", { id: 16, reply: null });
    });

    it("clears the theme cache even before the theme service was previously used", async () => {
        await callIpc("clearStorage", 15, []);

        expect(mockThemeService.logout).toHaveBeenCalledOnce();
        expect(clearData).toHaveBeenCalledExactlyOnceWith(session);
        expect(send).toHaveBeenCalledWith("ipcReply", { id: 15, reply: null });
    });
});

describe("ipcCall: breadcrumbs", () => {
    const session = { fetch: vi.fn<typeof fetch>() };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
        vi.spyOn(global, "fetch").mockResolvedValue(new Response(null, { status: 404 }));
        (global as unknown as { mainWindow: unknown }).mainWindow = {
            webContents: { send, session },
            setTouchBar: vi.fn(),
        };
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("loads avatars through the window session so authenticated media interception applies", async () => {
        const avatarUrl = "https://example.org/_matrix/media/v3/thumbnail/example.org/avatar";
        const bytes = new Uint8Array([1, 2, 3]);
        session.fetch.mockResolvedValue(new Response(bytes));
        const icon = {} as Electron.NativeImage;
        vi.mocked(nativeImage.createFromBuffer).mockReturnValue(icon);

        await callIpc("breadcrumbs", 16, [
            [
                { roomId: "!room:example.org", avatarUrl, initial: "R" },
                { roomId: "!no-avatar:example.org", avatarUrl: null, initial: "N" },
            ],
        ]);

        expect(session.fetch).toHaveBeenCalledExactlyOnceWith(avatarUrl);
        expect(global.fetch).not.toHaveBeenCalled();
        await vi.waitFor(() => {
            expect(nativeImage.createFromBuffer).toHaveBeenCalledExactlyOnceWith(Buffer.from(bytes));
            expect(vi.mocked(TouchBar.TouchBarButton).mock.instances[0]).toMatchObject({ icon, label: "" });
        });
    });
});

describe("ipcCall: callDisplayMediaCallback", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(consumeDisplayMediaCallback).mockReset();
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: { send } };
    });

    it("invokes the consumed callback once with the chosen video source", async () => {
        const callback = vi.fn();
        vi.mocked(consumeDisplayMediaCallback).mockReturnValue(callback);

        await callIpc("callDisplayMediaCallback", 13, [{ id: "screen:1" }]);

        expect(consumeDisplayMediaCallback).toHaveBeenCalledTimes(1);
        expect(callback).toHaveBeenCalledWith({ video: { id: "screen:1" } });
        expect(send).toHaveBeenCalledWith("ipcReply", { id: 13, reply: null });
    });

    it("is a safe no-op when a stale or duplicate IPC finds no pending callback", async () => {
        vi.mocked(consumeDisplayMediaCallback).mockReturnValue(null);

        await callIpc("callDisplayMediaCallback", 14, [{}]);

        expect(send).toHaveBeenCalledWith("ipcReply", { id: 14, reply: null });
    });
});

describe("whisper IPC bridge", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        const trusted = { send };
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: trusted };
        whisperService.getStatus.mockResolvedValue({
            state: "ready",
            model: "ggml-base-q5_1.bin",
            modelDownloaded: true,
        });
        whisperService.transcribe.mockResolvedValue({ text: "transcript" });
    });

    function trustedEvent() {
        return {
            sender: (global as unknown as { mainWindow: { webContents: unknown } }).mainWindow.webContents,
            senderFrame: { url: "vector://vector/webapp/" },
        };
    }

    it("routes all operations and trusts only the main window app frame", async () => {
        const event = trustedEvent();
        await expect(ipcHandlers["whisper:getStatus"](event)).resolves.toMatchObject({ state: "ready" });
        await ipcHandlers["whisper:ensureModel"](event);
        await expect(ipcHandlers["whisper:transcribe"](event, new Uint8Array([1]))).resolves.toEqual({
            text: "transcript",
        });
        await ipcHandlers["whisper:cancel"](event);
        await ipcHandlers["whisper:deleteModel"](event);
        expect(whisperService.ensureModel).toHaveBeenCalledOnce();
        expect(whisperService.cancel).toHaveBeenCalledOnce();
        expect(whisperService.deleteModel).toHaveBeenCalledOnce();

        expect(() => ipcHandlers["whisper:getStatus"]({ sender: {} })).toThrow("Invalid IPC sender");
    });

    it("rejects non-app frames for every operation", () => {
        const event = { ...trustedEvent(), senderFrame: { url: "https://attacker.example/" } };
        for (const channel of [
            "whisper:getStatus",
            "whisper:ensureModel",
            "whisper:transcribe",
            "whisper:cancel",
            "whisper:deleteModel",
        ]) {
            expect(() => ipcHandlers[channel](event, new Uint8Array([1]))).toThrow("Invalid IPC sender");
        }
        for (const operation of Object.values(whisperService)) expect(operation).not.toHaveBeenCalled();
    });

    it("rejects non-audio payloads", () => {
        expect(() => ipcHandlers["whisper:transcribe"](trustedEvent(), "not audio")).toThrow(
            "Audio must be a WAV file",
        );
    });

    it("rejects a DataView and non-Uint8 views at the boundary", () => {
        expect(() => ipcHandlers["whisper:transcribe"](trustedEvent(), new DataView(new ArrayBuffer(4)))).toThrow(
            "Audio must be a WAV file",
        );
        expect(() => ipcHandlers["whisper:transcribe"](trustedEvent(), new Int16Array([1, 2]))).toThrow(
            "Audio must be a WAV file",
        );
    });

    it("rejects an empty or oversized buffer before touching the service", () => {
        expect(() => ipcHandlers["whisper:transcribe"](trustedEvent(), new Uint8Array(0))).toThrow(
            "Audio must be a WAV file",
        );
        const oversized = new Uint8Array(25 * 1024 * 1024 + 1);
        expect(() => ipcHandlers["whisper:transcribe"](trustedEvent(), oversized)).toThrow(
            "Audio must be a WAV file",
        );
    });
});

describe("localInference IPC error sanitization", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("rejects untrusted senders and sanitizes sidecar errors to stable codes", async () => {
        const trusted = { send };
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: trusted };

        await expect(
            ipcHandlers["localInference"](
                { sender: trusted, senderFrame: { url: "https://attacker.example/" } },
                { action: "status" },
            ),
        ).rejects.toThrow("Invalid IPC sender");

        await expect(
            ipcHandlers["localInference"](
                { sender: trusted, senderFrame: { url: "vector://vector/webapp/" } },
                "not-an-object",
            ),
        ).rejects.toThrow("local-inference:invalid-request");

        // The dark gate must fail closed before sidecar integrity checks.
        await expect(
            ipcHandlers["localInference"](
                { sender: trusted, senderFrame: { url: "vector://vector/webapp/" } },
                { action: "status" },
            ),
        ).rejects.toThrow(/^local-inference:acl$/);
    });
});

describe("factCheck IPC bridge", () => {
    const item = {
        upstream_id: "item-1",
        canonical_url: "https://www.sec.gov/item/1",
        canonical_title: "Official title",
        raw_excerpt_sha256: "a".repeat(64),
    };
    function trustedEvent() {
        const trusted = { send };
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: trusted };
        return { sender: trusted, senderFrame: { url: "vector://vector/webapp/" } };
    }
    beforeEach(() => {
        vi.clearAllMocks();
        factCheckVerify.mockResolvedValue({ verdict: "VERIFIED_LOCAL" });
    });
    it("accepts a valid payload", async () => {
        await expect(ipcHandlers["factCheck:verifyItem"](trustedEvent(), item)).resolves.toEqual({ verdict: "VERIFIED_LOCAL" });
        expect(factCheckVerify).toHaveBeenCalledWith(item);
    });
    it.each([
        null,
        "bad",
        { ...item, upstream_id: 4 },
        { ...item, canonical_title: "x".repeat(100_001) },
        { ...item, upstream_id: "x".repeat(2049) },
        { ...item, extra: true },
    ])("rejects malformed payload %#", async (payload) => {
        await expect(ipcHandlers["factCheck:verifyItem"](trustedEvent(), payload)).rejects.toThrow("fact-check:invalid-request");
        expect(factCheckVerify).not.toHaveBeenCalled();
    });
    it("rejects an off-allowlist domain at the IPC boundary", async () => {
        await expect(ipcHandlers["factCheck:verifyItem"](trustedEvent(), { ...item, canonical_url: "https://evil.example/x" })).rejects.toThrow("fact-check:invalid-request");
        expect(factCheckVerify).not.toHaveBeenCalled();
    });
    it("registers only the explicit channel in the preload allowlist", () => {
        const preload = readFileSync(new URL("./preload.cts", import.meta.url), "utf8");
        const channels = preload.match(/const CHANNELS = \[([\s\S]*?)\];/)?.[1] ?? "";
        expect(channels).toContain('"factCheck:verifyItem"');
        expect(channels).not.toContain('"factCheck:verifyItem:notAllowed"');
        expect(preload).toContain("if (!CHANNELS.includes(channel))");
    });
});

const originalDispatchS2Infer = dispatchS2Infer.getMockImplementation();

describe("hardware status IPC", () => {
    it("returns the evaluated hardware status for a trusted renderer", async () => {
        const trusted = { send };
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: trusted };
        mockStore.get.mockImplementation((key: string) => (key === "modelTierOverride" ? "fallback" : undefined));

        const status = await ipcHandlers["s2Infer:hardwareStatus"]({
            sender: trusted,
            senderFrame: { url: "vector://vector/webapp/" },
        });
        expect(status).toEqual(
            expect.objectContaining({
                tier: expect.stringMatching(/^(primary|fallback|disabled)$/),
                detectedTier: expect.stringMatching(/^(primary|fallback|disabled)$/),
                effectiveTier: expect.stringMatching(/^(primary|fallback|disabled)$/),
                reason: expect.stringMatching(/^(ok|fallback-active|below-minimum|low-disk|probe-failed)$/),
                overrideApplied: expect.any(Boolean),
                overrideRejected: expect.any(Boolean),
            }),
        );
        expect(status).not.toHaveProperty("targetDir");
    });

    it("rejects an untrusted sender", async () => {
        const trusted = { send };
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: trusted };
        await expect(
            ipcHandlers["s2Infer:hardwareStatus"]({
                sender: trusted,
                senderFrame: { url: "https://attacker.example/" },
            }),
        ).rejects.toThrow("Invalid IPC sender");
    });
});

describe("supervisor endpoint IPC forwarding", () => {
    afterEach(() => {
        dispatchS2Infer.mockImplementation(originalDispatchS2Infer!);
        vi.mocked(getConfig).mockReset();
    });
    beforeEach(() => {
        vi.clearAllMocks();
        mockStore.get.mockReturnValue(undefined);
        dispatchS2Infer.mockResolvedValue({ ok: true });
        vi.mocked(getConfig).mockReturnValue({
            brand: "test",
            help_url: "https://example.test",
            web_base_url: "https://example.test",
            supervisorEndpoint: "https://models.example/v1",
            features: { feature_msa_local_switcher: true },
        });
    });

    it.each(["localInference", "s2Infer:dispatch"])("forwards config.supervisorEndpoint through %s", async (channel) => {
        const trusted = { send };
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: trusted };
        const request = { action: "request", method: "models.list" };

        await expect(
            ipcHandlers[channel]({ sender: trusted, senderFrame: { url: "vector://vector/webapp/" } }, request),
        ).resolves.toEqual({ ok: true });
        expect(dispatchS2Infer).toHaveBeenCalledWith(
            "/tmp/theme-test",
            request,
            expect.objectContaining({ supervisorEndpoint: "https://models.example/v1" }),
            "https://models.example/v1",
        );
    });

    it.each(["localInference", "s2Infer:dispatch"])(
        "prefers a persisted supervisor endpoint through %s",
        async (channel) => {
            const trusted = { send };
            (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: trusted };
            const request = { action: "request", method: "models.list" };
            mockStore.get.mockImplementation((key: string) =>
                key === "supervisorEndpoint" ? "https://persisted.example/v2" : undefined,
            );

            await ipcHandlers[channel]({ sender: trusted, senderFrame: { url: "vector://vector/webapp/" } }, request);

            expect(dispatchS2Infer).toHaveBeenCalledWith(
                "/tmp/theme-test",
                request,
                expect.objectContaining({ supervisorEndpoint: "https://models.example/v1" }),
                "https://persisted.example/v2",
            );
        },
    );

    it.each(["localInference", "s2Infer:dispatch"])(
        "falls back to config.supervisorEndpoint when the persisted value is empty through %s",
        async (channel) => {
            const trusted = { send };
            (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: trusted };
            const request = { action: "request", method: "models.list" };
            mockStore.get.mockReturnValue("");

            await ipcHandlers[channel]({ sender: trusted, senderFrame: { url: "vector://vector/webapp/" } }, request);

            expect(dispatchS2Infer).toHaveBeenCalledWith(
                "/tmp/theme-test",
                request,
                expect.objectContaining({ supervisorEndpoint: "https://models.example/v1" }),
                "https://models.example/v1",
            );
        },
    );
});

it("rejects untrusted senders and dark-gates models.list when feature_msa_local_switcher is off", async () => {
    vi.mocked(getConfig).mockReturnValue({
        brand: "test",
        help_url: "https://example.test",
        web_base_url: "https://example.test",
        features: { feature_msa_local_switcher: false },
    });
        const trusted = { send };
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: trusted };

        await expect(
            ipcHandlers["s2Infer:dispatch"](
                { sender: trusted, senderFrame: { url: "https://attacker.example/" } },
                { action: "request", method: "models.list" },
            ),
        ).rejects.toThrow("Invalid IPC sender");

        await expect(
            ipcHandlers["s2Infer:dispatch"](
                { sender: trusted, senderFrame: { url: "vector://vector/webapp/" } },
                "not-an-object",
            ),
        ).rejects.toThrow("local-inference:invalid-request");

        await expect(
            ipcHandlers["s2Infer:dispatch"](
                { sender: trusted, senderFrame: { url: "vector://vector/webapp/" } },
                { action: "request", method: "models.list" },
            ),
        ).rejects.toThrow(/^local-inference:acl$/);
    });
