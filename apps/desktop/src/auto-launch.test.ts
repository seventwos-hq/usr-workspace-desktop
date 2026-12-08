/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { beforeEach, describe, expect, it, vi } from "vitest";

import { AutoLaunch } from "./auto-launch.js";

const { store, enable, disable, isEnabled } = vi.hoisted(() => ({
    store: {
        get: vi.fn<(key: string) => boolean>(),
        set: vi.fn<(key: string, value: boolean) => void>(),
    },
    enable: vi.fn<() => Promise<void>>(),
    disable: vi.fn<() => Promise<void>>(),
    isEnabled: vi.fn<() => Promise<boolean>>(),
}));

vi.mock("./store.js", () => ({ default: { instance: store } }));
vi.mock("./config.js", () => ({ getConfig: () => ({ brand: "TestApp" }) }));
vi.mock("auto-launch", () => ({
    default: class {
        public opts: { isHiddenOnLaunch: boolean };

        public constructor(opts: { isHidden?: boolean }) {
            this.opts = { isHiddenOnLaunch: opts.isHidden ?? false };
        }

        public enable = enable;
        public disable = disable;
        public isEnabled = isEnabled;
    },
}));

beforeEach(() => {
    vi.clearAllMocks();
    store.get.mockReturnValue(true);
    enable.mockResolvedValue();
    disable.mockResolvedValue();
    isEnabled.mockResolvedValue(true);
});

describe("AutoLaunch", () => {
    it.each([
        ["enabled", false, true],
        ["minimised", true, true],
        ["disabled", false, false],
    ] as const)("persists %s state on success", async (state, minimised, enabled) => {
        store.get.mockReturnValue(!minimised);
        const autoLaunch = AutoLaunch.instance;
        autoLaunch.opts.isHiddenOnLaunch = !minimised;

        await autoLaunch.setState(state);

        expect(store.set).toHaveBeenCalledOnce();
        expect(store.set).toHaveBeenCalledWith("openAtLoginMinimised", minimised);
        expect(autoLaunch.opts.isHiddenOnLaunch).toBe(minimised);
        if (enabled) {
            expect(enable).toHaveBeenCalledOnce();
            expect(disable).not.toHaveBeenCalled();
        } else {
            expect(disable).toHaveBeenCalledOnce();
            expect(enable).not.toHaveBeenCalled();
        }
    });

    it("restores the persisted and in-memory options when enabling fails", async () => {
        const error = new Error("enable failed");
        const autoLaunch = AutoLaunch.instance;
        autoLaunch.opts.isHiddenOnLaunch = true;
        enable.mockRejectedValue(error);

        await expect(autoLaunch.setState("enabled")).rejects.toBe(error);

        expect(store.set).toHaveBeenCalledWith("openAtLoginMinimised", false);
        expect(store.set).toHaveBeenLastCalledWith("openAtLoginMinimised", true);
        expect(autoLaunch.opts.isHiddenOnLaunch).toBe(true);
    });

    it("restores the persisted and in-memory options when disabling fails", async () => {
        const error = new Error("disable failed");
        store.get.mockReturnValue(true);
        const autoLaunch = AutoLaunch.instance;
        autoLaunch.opts.isHiddenOnLaunch = true;
        disable.mockRejectedValue(error);

        await expect(autoLaunch.setState("disabled")).rejects.toBe(error);

        expect(store.set).toHaveBeenCalledWith("openAtLoginMinimised", false);
        expect(store.set).toHaveBeenLastCalledWith("openAtLoginMinimised", true);
        expect(autoLaunch.opts.isHiddenOnLaunch).toBe(true);
    });
});
