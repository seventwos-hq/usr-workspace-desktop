/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app, nativeImage } from "electron";

import { _t } from "./language-helper.js";

const { ipcHandlers, mainWindow } = vi.hoisted(() => ({
    ipcHandlers: {} as Record<string, (event: unknown, ...args: any[]) => void>,
    mainWindow: {
        flashFrame: vi.fn(),
        setOverlayIcon: vi.fn(),
    },
}));

vi.mock("electron", () => ({
    app: { badgeCount: 0 },
    ipcMain: {
        on: vi.fn((channel: string, handler: (event: unknown, ...args: any[]) => void) => {
            ipcHandlers[channel] = handler;
        }),
    },
    nativeImage: { createFromBuffer: vi.fn().mockReturnValue("overlay-image") },
}));
vi.mock("./language-helper.js", () => ({ _t: vi.fn((key: string) => key) }));

type BadgeHandler = (event: unknown, count: number, imageBuffer?: Buffer, isError?: boolean) => void;

async function loadBadge(platform: NodeJS.Platform): Promise<BadgeHandler> {
    vi.spyOn(process, "platform", "get").mockReturnValue(platform);
    await import("./badge.js");
    return ipcHandlers.setBadgeCount as BadgeHandler;
}

describe("badge", () => {
    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        app.badgeCount = 0;
        vi.stubGlobal("mainWindow", mainWindow);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        for (const channel of Object.keys(ipcHandlers)) delete ipcHandlers[channel];
    });

    it.each(["darwin", "linux"] as const)("updates the dock badge count on %s", async (platform) => {
        const setBadgeCount = await loadBadge(platform);

        setBadgeCount({}, 7);

        expect(app.badgeCount).toBe(7);
        expect(mainWindow.setOverlayIcon).not.toHaveBeenCalled();
    });

    it("clears the dock badge and stops window flashing at zero", async () => {
        const setBadgeCount = await loadBadge("darwin");
        setBadgeCount({}, 3);

        setBadgeCount({}, 0);

        expect(app.badgeCount).toBe(0);
        expect(mainWindow.flashFrame).toHaveBeenCalledWith(false);
    });

    it("uses a notification overlay for a Windows unread count", async () => {
        const setBadgeCount = await loadBadge("win32");
        const imageBuffer = Buffer.from("badge-image");

        setBadgeCount({}, 4, imageBuffer);

        expect(nativeImage.createFromBuffer).toHaveBeenCalledWith(imageBuffer);
        expect(_t).toHaveBeenCalledWith("icon_overlay|description_notifications", { count: 4 });
        expect(mainWindow.setOverlayIcon).toHaveBeenCalledWith(
            "overlay-image",
            "icon_overlay|description_notifications",
        );
        expect(app.badgeCount).toBe(0);
    });

    it("uses the error description for a Windows error overlay", async () => {
        const setBadgeCount = await loadBadge("win32");

        setBadgeCount({}, 1, Buffer.from("error-image"), true);

        expect(_t).toHaveBeenCalledWith("icon_overlay|description_error");
        expect(mainWindow.setOverlayIcon).toHaveBeenCalledWith("overlay-image", "icon_overlay|description_error");
    });

    it("clears the Windows overlay and stops window flashing at zero", async () => {
        const setBadgeCount = await loadBadge("win32");

        setBadgeCount({}, 0);

        expect(mainWindow.flashFrame).toHaveBeenCalledWith(false);
        expect(mainWindow.setOverlayIcon).toHaveBeenCalledWith(null, "");
        expect(app.badgeCount).toBe(0);
        expect(nativeImage.createFromBuffer).not.toHaveBeenCalled();
    });
});
