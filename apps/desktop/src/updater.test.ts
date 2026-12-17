/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { start } from "./updater.js";

const mocks = vi.hoisted(() => {
    const autoUpdater = {
        checkForUpdates: vi.fn(),
        getFeedURL: vi.fn(),
        on: vi.fn(),
        quitAndInstall: vi.fn(),
        setFeedURL: vi.fn(),
    };
    autoUpdater.on.mockReturnValue(autoUpdater);

    return {
        access: vi.fn(),
        autoUpdater,
        autoUpdaterHandlers: {} as Record<string, (...args: any[]) => void>,
        ipcHandlers: {} as Record<string, (...args: any[]) => unknown>,
        release: vi.fn(),
        send: vi.fn(),
        storeData: {} as Record<string, unknown>,
    };
});

vi.mock("./store.js", () => ({
    default: {
        instance: {
            get: vi.fn((key: string) => mocks.storeData[key]),
            set: vi.fn((key: string, value: unknown) => {
                mocks.storeData[key] = value;
            }),
            delete: vi.fn((key: string) => {
                delete mocks.storeData[key];
            }),
        },
    },
}));

vi.mock("electron", () => ({
    app: { getVersion: vi.fn(() => "1.2.3") },
    autoUpdater: Object.assign(mocks.autoUpdater, {
        on: vi.fn((event: string, listener: (...args: any[]) => void) => {
            mocks.autoUpdaterHandlers[event] = listener;
            return mocks.autoUpdater;
        }),
    }),
    ipcMain: {
        emit: vi.fn(),
        on: vi.fn((event: string, listener: (...args: any[]) => unknown) => {
            mocks.ipcHandlers[event] = listener;
        }),
    },
}));
vi.mock("node:fs/promises", () => ({ default: { access: mocks.access } }));
vi.mock("node:os", () => ({ default: { release: mocks.release } }));
vi.mock("./squirrelhooks.js", () => ({ getSquirrelExecutable: vi.fn(() => "Update.exe") }));
vi.mock("./language-helper.js", () => ({ _t: vi.fn((key: string) => key) }));
vi.mock("./ipc.js", () => ({ initialisePromise: Promise.resolve() }));
vi.mock("./config.js", () => ({ getConfig: vi.fn(() => ({ brand: "Seventwos Workspace" })) }));

const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
const originalArch = Object.getOwnPropertyDescriptor(process, "arch")!;

function setProcessProperty(property: "platform" | "arch", value: string): void {
    Object.defineProperty(process, property, { configurable: true, value });
}

describe("updater", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        for (const key of Object.keys(mocks.storeData)) delete mocks.storeData[key];
        vi.useFakeTimers();
        setProcessProperty("platform", "darwin");
        setProcessProperty("arch", "x64");
        mocks.release.mockReturnValue("23.1.0");
        mocks.access.mockResolvedValue(undefined);
        mocks.autoUpdater.getFeedURL.mockReturnValue("https://updates.example.invalid/macos/releases.json");
        vi.stubGlobal("fetch", vi.fn());
        global.mainWindow = { webContents: { send: mocks.send } } as any;
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        Object.defineProperty(process, "platform", originalPlatform);
        Object.defineProperty(process, "arch", originalArch);
        delete (global as any).mainWindow;
    });

    it("resolves the macOS JSON feed and normalizes the base URL", async () => {
        await start("https://updates.example.invalid/stable");

        expect(mocks.autoUpdater.setFeedURL).toHaveBeenCalledWith({
            url: "https://updates.example.invalid/stable/macos/releases.json",
            serverType: "json",
        });
    });

    it("resolves the Windows architecture feed", async () => {
        setProcessProperty("platform", "win32");
        setProcessProperty("arch", "arm64");

        await start("https://updates.example.invalid/stable/");

        expect(mocks.access).toHaveBeenCalledWith("Update.exe");
        expect(mocks.autoUpdater.setFeedURL).toHaveBeenCalledWith({
            url: "https://updates.example.invalid/stable/win32/arm64/",
            serverType: undefined,
        });
    });

    it("checks for updates when the release feed contains a newer version", async () => {
        vi.mocked(fetch).mockResolvedValue({
            headers: new Headers(),
            ok: true,
            status: 200,
            json: vi.fn().mockResolvedValue({ currentRelease: "2.0.0" }),
        } as any);
        await start("https://updates.example.invalid/stable");
        mocks.autoUpdater.getFeedURL.mockReturnValue("https://updates.example.invalid/stable/macos/releases.json");

        await vi.advanceTimersByTimeAsync(30_000);

        expect(fetch).toHaveBeenCalledWith("https://updates.example.invalid/stable/macos/releases.json", {
            headers: undefined,
        });
        expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledOnce();
    });

    it("rejects update setup on an unsupported platform", async () => {
        setProcessProperty("platform", "linux");

        await start("https://updates.example.invalid/beta");

        expect(mocks.autoUpdater.setFeedURL).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it("propagates download errors to the renderer", () => {
        mocks.autoUpdaterHandlers.error(new Error("Network unavailable"));

        expect(mocks.send).toHaveBeenCalledWith("check_updates", "Network unavailable");
    });

    it("redacts URL credentials and query secrets from updater errors", () => {
        mocks.autoUpdaterHandlers.error(
            new Error(
                "Download failed for https://user:password@updates.example.invalid/releases.json?token=super-secret",
            ),
        );

        const status = mocks.send.mock.calls[0][1] as string;
        expect(status).not.toContain("super-secret");
        expect(status).not.toContain("password");
        expect(status).not.toContain("user@");
        expect(status).toContain("https://updates.example.invalid/releases.json");
    });

    it("replaces unparseable URLs with a placeholder in updater errors", () => {
        mocks.autoUpdaterHandlers.error(new Error("Bad feed https://[not-a-url"));

        expect(mocks.send).toHaveBeenCalledWith("check_updates", "Bad feed [redacted URL]");
    });

    it("registers the manual update and install IPC channels", () => {
        expect(Object.keys(mocks.ipcHandlers)).toEqual(expect.arrayContaining(["install_update", "check_updates"]));
    });

    it("flags the app as quitting before installing an update", () => {
        (global as any).appQuitting = false;

        mocks.ipcHandlers.install_update();

        expect((global as any).appQuitting).toBe(true);
        expect(mocks.autoUpdater.quitAndInstall).toHaveBeenCalledOnce();
    });

    it("forwards an available update to the renderer", () => {
        mocks.autoUpdaterHandlers["update-available"](new Event("update-available"));

        expect(mocks.send).toHaveBeenCalledWith("check_updates", true);
    });

    it("reports no update to the renderer when nothing has been downloaded", () => {
        mocks.autoUpdaterHandlers["update-not-available"](new Event("update-not-available"));

        expect(mocks.send).toHaveBeenCalledWith("check_updates", false);
    });

    it("clears stored ETag when update_base_url changes and does not send stale If-None-Match", async () => {
        mocks.storeData.updateEtag = '"old-etag"';
        mocks.storeData.updateEtagUrl = "https://updates.example.invalid/old/macos/releases.json";
        vi.mocked(fetch).mockResolvedValue({
            headers: new Headers({ etag: '"new-etag"' }),
            ok: true,
            status: 200,
            json: vi.fn().mockResolvedValue({ currentRelease: "1.2.3" }),
        } as any);

        await start("https://updates.example.invalid/new");
        expect(mocks.storeData.updateEtag).toBeUndefined();
        mocks.autoUpdater.getFeedURL.mockReturnValue("https://updates.example.invalid/new/macos/releases.json");

        await vi.advanceTimersByTimeAsync(30_000);

        expect(fetch).toHaveBeenCalledWith("https://updates.example.invalid/new/macos/releases.json", {
            headers: undefined,
        });
        expect(mocks.storeData.updateEtag).toBe('"new-etag"');
        expect(mocks.storeData.updateEtagUrl).toBe("https://updates.example.invalid/new/macos/releases.json");
    });

    it("rejects malformed stored ETag, ignores invalid response ETag, and rejects unexpected 304", async () => {
        mocks.storeData.updateEtag = "bad\r\netag";
        mocks.storeData.updateEtagUrl = "https://updates.example.invalid/stable/macos/releases.json";
        const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
        vi.mocked(fetch).mockResolvedValue({
            headers: new Headers({ etag: "unquoted-invalid-etag" }),
            ok: false,
            status: 304,
            statusText: "Not Modified",
        } as any);

        await start("https://updates.example.invalid/stable");
        mocks.autoUpdater.getFeedURL.mockReturnValue("https://updates.example.invalid/stable/macos/releases.json");

        await vi.advanceTimersByTimeAsync(30_000);

        expect(fetch).toHaveBeenCalledWith("https://updates.example.invalid/stable/macos/releases.json", {
            headers: undefined,
        });
        expect(mocks.storeData.updateEtag).toBeUndefined();
        expect(errorSpy).toHaveBeenCalledWith(
            "Error checking for updates https://updates.example.invalid/stable/macos/releases.json",
            expect.objectContaining({ message: "unexpected response 304" }),
        );
        errorSpy.mockRestore();
    });

    it("caches a downloaded update and forwards it to the renderer", () => {
        const releaseDate = new Date("2026-01-01T00:00:00Z");
        const update = {
            releaseNotes: "notes",
            releaseName: "2.0.0",
            releaseDate,
            updateURL: "https://updates.example.invalid/2.0.0",
        };

        mocks.autoUpdaterHandlers["update-downloaded"](new Event("update-downloaded"), ...Object.values(update));

        expect(mocks.send).toHaveBeenCalledWith("update-downloaded", update);
    });

    it("re-sends the cached download instead of checking again when an update is pending", async () => {
        const releaseDate = new Date("2026-01-01T00:00:00Z");
        const update = {
            releaseNotes: "notes",
            releaseName: "2.0.0",
            releaseDate,
            updateURL: "https://updates.example.invalid/2.0.0",
        };
        await start("https://updates.example.invalid/stable");
        mocks.autoUpdaterHandlers["update-downloaded"](new Event("update-downloaded"), ...Object.values(update));
        mocks.send.mockClear();

        await mocks.ipcHandlers.check_updates();
        mocks.autoUpdaterHandlers["update-not-available"](new Event("update-not-available"));

        expect(vi.mocked(fetch)).not.toHaveBeenCalled();
        expect(mocks.send).toHaveBeenCalledWith("update-downloaded", update);
        expect(mocks.send).toHaveBeenCalledTimes(2);
    });
});
