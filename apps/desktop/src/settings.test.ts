/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { beforeEach, describe, expect, it, vi } from "vitest";
import { type BrowserWindow } from "electron";

import "./settings.js";

const {
    autoLaunchGetState,
    autoLaunchSetState,
    ipcHandle,
    storeGet,
    storeSet,
    trayCreate,
    trayDestroy,
    trayHasTray,
} = vi.hoisted(() => ({
    autoLaunchGetState: vi.fn(),
    autoLaunchSetState: vi.fn(),
    ipcHandle: vi.fn(),
    storeGet: vi.fn(),
    storeSet: vi.fn(),
    trayCreate: vi.fn(),
    trayDestroy: vi.fn(),
    trayHasTray: vi.fn(),
}));

vi.mock("electron", () => ({ ipcMain: { handle: ipcHandle } }));
vi.mock("./auto-launch.js", () => ({
    AutoLaunch: { instance: { getState: autoLaunchGetState, setState: autoLaunchSetState } },
}));
vi.mock("./store.js", () => ({
    default: class Store {
        public static instance = { get: storeGet, set: storeSet };
    },
}));
vi.mock("./tray.js", () => ({ create: trayCreate, destroy: trayDestroy, hasTray: trayHasTray }));

type SettingHandler = (event: unknown, ...args: any[]) => Promise<any>;

const registeredHandlers = new Map<string, SettingHandler>(
    ipcHandle.mock.calls.map(([name, callback]) => [name, callback as SettingHandler]),
);

function handler(name: string): SettingHandler {
    const registered = registeredHandlers.get(name);
    if (!registered) throw new Error(`Missing IPC handler: ${name}`);
    return registered;
}

const getSetting = (name: string): Promise<any> => handler("getSettingValue")({}, name);
const setSetting = (name: string, value: any): Promise<void> => handler("setSettingValue")({}, name, value);
const getSupportedSettings = (): Promise<Record<string, boolean>> => handler("getSupportedSettings")({});

beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    global.mainWindow = {
        autoHideMenuBar: false,
        setMenuBarVisibility: vi.fn(),
        setContentProtection: vi.fn(),
    } as unknown as BrowserWindow;
});

describe("auto launch setting", () => {
    it("reads and writes through AutoLaunch", async () => {
        autoLaunchGetState.mockResolvedValue("minimised");

        await expect(getSetting("Electron.autoLaunch")).resolves.toBe("minimised");
        await setSetting("Electron.autoLaunch", "enabled");

        expect(autoLaunchSetState).toHaveBeenCalledWith("enabled");
    });
});

describe("menu bar setting", () => {
    it("reads visibility and writes both the store and window", async () => {
        global.mainWindow!.autoHideMenuBar = true;

        await expect(getSetting("Electron.alwaysShowMenuBar")).resolves.toBe(false);
        await setSetting("Electron.alwaysShowMenuBar", true);

        expect(storeSet).toHaveBeenCalledWith("autoHideMenuBar", false);
        expect(global.mainWindow!.autoHideMenuBar).toBe(false);
        expect(global.mainWindow!.setMenuBarVisibility).toHaveBeenCalledWith(true);
    });

    it("is reported as unsupported on macOS", async () => {
        vi.spyOn(process, "platform", "get").mockReturnValue("darwin");

        await expect(getSupportedSettings()).resolves.toMatchObject({ "Electron.alwaysShowMenuBar": false });
    });
});

describe("tray setting", () => {
    it("reads tray presence", async () => {
        trayHasTray.mockReturnValue(true);

        await expect(getSetting("Electron.showTrayIcon")).resolves.toBe(true);
    });

    it("creates a tray and persists the preference when enabled", async () => {
        await setSetting("Electron.showTrayIcon", true);

        expect(trayCreate).toHaveBeenCalledTimes(1);
        expect(trayDestroy).not.toHaveBeenCalled();
        expect(storeSet).toHaveBeenCalledWith("minimizeToTray", true);
    });

    it("destroys a tray and persists the preference when disabled", async () => {
        await setSetting("Electron.showTrayIcon", false);

        expect(trayDestroy).toHaveBeenCalledTimes(1);
        expect(trayCreate).not.toHaveBeenCalled();
        expect(storeSet).toHaveBeenCalledWith("minimizeToTray", false);
    });

    it("is reported as unsupported on macOS without touching the tray", async () => {
        vi.spyOn(process, "platform", "get").mockReturnValue("darwin");

        await expect(getSupportedSettings()).resolves.toMatchObject({ "Electron.showTrayIcon": false });
        expect(trayCreate).not.toHaveBeenCalled();
        expect(trayDestroy).not.toHaveBeenCalled();
    });
});

describe("setting IPC", () => {
    it("reports support for auto launch and rejects menu and tray settings only on macOS", async () => {
        vi.spyOn(process, "platform", "get").mockReturnValue("linux");

        await expect(getSupportedSettings()).resolves.toMatchObject({
            "Electron.autoLaunch": true,
            "Electron.alwaysShowMenuBar": true,
            "Electron.showTrayIcon": true,
        });
    });

    it("rejects unknown settings", async () => {
        await expect(getSetting("Electron.notASetting")).rejects.toThrow("Unknown setting: Electron.notASetting");
        await expect(setSetting("Electron.notASetting", true)).rejects.toThrow(
            "Unknown setting: Electron.notASetting",
        );
    });
});
