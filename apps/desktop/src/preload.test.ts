/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import vm from "node:vm";
import { createRequire } from "node:module";

const mocks = vi.hoisted(() => ({
    exposeInMainWorld: vi.fn(),
    on: vi.fn(),
    send: vi.fn(),
    invoke: vi.fn(),
    emit: vi.fn(),
}));

const expectedChannels = [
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
] as const;

type PreloadApi = {
    on: (channel: string, listener: (...args: unknown[]) => void) => void;
    send: (channel: string, ...args: unknown[]) => void;
    onEgressStatus: (listener: (payload: unknown) => void) => () => void;
};

let api: PreloadApi;

beforeAll(async () => {
    const { transformFileAsync } = createRequire(import.meta.url)("@babel/core") as {
        transformFileAsync: (file: string, options: object) => Promise<{ code: string | null } | null>;
    };
    const result = await transformFileAsync(new URL("./preload.cts", import.meta.url).pathname, {
        presets: [
            "@babel/preset-typescript",
            ["@babel/preset-env", { modules: "commonjs", targets: { node: "current" } }],
        ],
    });
    if (!result?.code) throw new Error("Failed to transform preload.cts");

    const electron = {
        contextBridge: { exposeInMainWorld: mocks.exposeInMainWorld },
        ipcRenderer: mocks,
    };
    const eventWindow = { addEventListener: vi.fn(), dispatchEvent: vi.fn() };
    vm.runInNewContext(`(function (require, module, exports) { ${result.code}\n })`, { console, window: eventWindow })(
        (id: string) => {
            if (id === "electron") return electron;
            if (id === "./data-saver-policy.cjs") return { installDataSaverPolicy: vi.fn() };
            throw new Error(`Unexpected preload dependency: ${id}`);
        },
        { exports: {} },
        {},
    );

    expect(mocks.exposeInMainWorld).toHaveBeenCalledExactlyOnceWith("electron", expect.any(Object));
    api = mocks.exposeInMainWorld.mock.calls[0][1] as PreloadApi;
});

beforeEach(() => {
    mocks.on.mockClear();
    mocks.send.mockClear();
});

describe("preload IPC channel allowlist", () => {
    it.each(expectedChannels)("forwards known channel %s through on exactly once", (channel) => {
        const listener = vi.fn();
        api.on(channel, listener);
        expect(mocks.on).toHaveBeenCalledExactlyOnceWith(channel, expect.any(Function));
    });

    it.each(expectedChannels)("forwards known channel %s through send exactly once", (channel) => {
        api.send(channel, "argument");
        expect(mocks.send).toHaveBeenCalledExactlyOnceWith(channel, "argument");
    });

    it("rejects unknown channels before ipcRenderer.on is used", () => {
        api.on("unknown-channel", vi.fn());
        expect(mocks.on).not.toHaveBeenCalled();
    });

    it("rejects unknown channels before ipcRenderer.send is used", () => {
        api.send("unknown-channel", "argument");
        expect(mocks.send).not.toHaveBeenCalled();
    });

    it("restricts egress-status from generic on/send and exposes validated onEgressStatus", () => {
        api.on("egress-status", vi.fn());
        api.send("egress-status", "spoof");
        expect(mocks.on).not.toHaveBeenCalled();
        expect(mocks.send).not.toHaveBeenCalled();

        const listener = vi.fn();
        const unsubscribe = api.onEgressStatus(listener);
        expect(typeof unsubscribe).toBe("function");
        unsubscribe();
    });
});
