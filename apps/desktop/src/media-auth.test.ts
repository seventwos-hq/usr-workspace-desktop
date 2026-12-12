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

type RequestDetails = { url: string; requestHeaders?: Record<string, string> };
type RequestListener = (request: RequestDetails, callback: (details: object) => void) => Promise<void>;

function listener(register: typeof onBeforeRequest): RequestListener {
    return register.mock.calls[0][0] as RequestListener;
}

function respondToMediaIpc(): void {
    ipcOnce.mockImplementation((channel, callback) => {
        if (channel === "serverSupportedVersions") callback({}, { versions: ["v1.11"] });
        if (channel === "userAccessToken") callback({}, "secret-token");
        if (channel === "homeserverUrl") callback({}, "https://matrix.example.com");
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    setupMediaAuth(window);
});

describe("media auth request failure callbacks", () => {
    it.each([
        ["before-request", onBeforeRequest],
        ["before-send-headers", onBeforeSendHeaders],
    ])("completes the %s callback without modifying the request after an error", async (_name, register) => {
        const callback = vi.fn();
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

        await listener(register)({ url: "not a valid URL" }, callback);

        expect(callback).toHaveBeenCalledTimes(1);
        expect(callback).toHaveBeenCalledWith({});
        expect(consoleError).toHaveBeenCalled();
        consoleError.mockRestore();
    });
});

describe("media URL rewriting", () => {
    it.each(["download", "thumbnail"])(
        "rewrites authenticated %s URLs after obtaining capabilities and a token over IPC",
        async (kind) => {
            respondToMediaIpc();
            const callback = vi.fn();
            const url = `https://matrix.example.com/_matrix/media/v3/${kind}/server/media-id?width=64`;

            await listener(onBeforeRequest)({ url }, callback);

            expect(callback).toHaveBeenCalledWith({
                redirectURL: `https://matrix.example.com/_matrix/client/v1/media/${kind}/server/media-id?width=64`,
            });
            expect(window.webContents.send).toHaveBeenCalledWith("serverSupportedVersions");
            expect(window.webContents.send).toHaveBeenCalledWith("userAccessToken");
        },
    );

    it("passes through unrelated URLs without requesting credentials", async () => {
        const callback = vi.fn();
        const url = "https://matrix.example.com/app/index.html?access_token=unrelated";

        await listener(onBeforeRequest)({ url }, callback);

        expect(callback).toHaveBeenCalledWith({});
        expect(callback).not.toHaveBeenCalledWith({ redirectURL: expect.any(String) });
        expect(ipcOnce).not.toHaveBeenCalled();
        expect(window.webContents.send).not.toHaveBeenCalled();
    });

    it("passes through media URLs when the homeserver lacks support", async () => {
        ipcOnce.mockImplementation((channel, callback) => {
            if (channel === "serverSupportedVersions") callback({}, { versions: ["v1.10"] });
            if (channel === "userAccessToken") callback({}, "secret-token");
        });
        const callback = vi.fn();

        await listener(onBeforeRequest)(
            { url: "https://matrix.example.com/_matrix/media/v3/download/server/media-id" },
            callback,
        );

        expect(callback).toHaveBeenCalledWith({});
    });
});

describe("media authorization headers", () => {
    it("adds the token obtained over IPC only for media on the user's homeserver", async () => {
        respondToMediaIpc();
        const callback = vi.fn();

        await listener(onBeforeSendHeaders)(
            {
                url: "https://matrix.example.com/_matrix/client/v1/media/download/server/media-id",
                requestHeaders: { Accept: "image/*" },
            },
            callback,
        );

        expect(callback).toHaveBeenCalledWith({
            requestHeaders: { Accept: "image/*", Authorization: "Bearer secret-token" },
        });
        expect(window.webContents.send).toHaveBeenCalledWith("homeserverUrl");
        expect(window.webContents.send).toHaveBeenCalledWith("userAccessToken");
    });

    it.each([
        "https://matrix.example.com/app/index.html",
        "https://attacker.example.com/_matrix/client/v1/media/download/server/media-id",
    ])("does not leak a token to %s", async (url) => {
        respondToMediaIpc();
        const callback = vi.fn();

        await listener(onBeforeSendHeaders)({ url, requestHeaders: { Accept: "image/*" } }, callback);

        expect(callback).toHaveBeenCalledWith({});
        expect(callback).not.toHaveBeenCalledWith({ requestHeaders: expect.anything() });
        const requestedChannels = ipcOnce.mock.calls.map(([channel]) => channel);
        expect(requestedChannels).not.toContain("userAccessToken");
    });
});
