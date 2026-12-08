/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { beforeEach, describe, expect, it, vi } from "vitest";
import { type BrowserWindow } from "electron";

import { setupMediaAuth } from "./media-auth.js";

const { ipcOnce, onBeforeRequest, onBeforeSendHeaders } = vi.hoisted(() => ({
    ipcOnce: vi.fn(),
    onBeforeRequest: vi.fn(),
    onBeforeSendHeaders: vi.fn(),
}));

vi.mock("electron", () => ({
    ipcMain: { once: ipcOnce },
    session: {
        defaultSession: {
            webRequest: { onBeforeRequest, onBeforeSendHeaders },
        },
    },
}));

const window = {
    webContents: { send: vi.fn() },
} as unknown as BrowserWindow;

beforeEach(() => {
    vi.clearAllMocks();
    setupMediaAuth(window);
});

describe("media auth request failure callbacks", () => {
    it.each([
        ["before-request", onBeforeRequest],
        ["before-send-headers", onBeforeSendHeaders],
    ])("completes the %s callback without modifying the request after an error", async (_name, register) => {
        const listener = register.mock.calls[0][0] as (
            request: { url: string },
            callback: (details: object) => void,
        ) => Promise<void>;
        const callback = vi.fn();
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

        await listener({ url: "not a valid URL" }, callback);

        expect(callback).toHaveBeenCalledTimes(1);
        expect(callback).toHaveBeenCalledWith({});
        expect(consoleError).toHaveBeenCalled();
        consoleError.mockRestore();
    });
});
