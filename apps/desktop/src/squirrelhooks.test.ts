/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import EventEmitter from "node:events";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { quit, spawn } = vi.hoisted(() => ({
    quit: vi.fn(),
    spawn: vi.fn(),
}));

vi.mock("electron", () => ({ app: { quit } }));
vi.mock("node:child_process", () => ({ spawn }));

const originalArgv = process.argv;
const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");

beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.spyOn(process, "exit").mockImplementation((() => undefined) as typeof process.exit);
    Object.defineProperty(process, "platform", { value: "win32" });
});

afterEach(() => {
    process.argv = originalArgv;
    if (originalPlatform) Object.defineProperty(process, "platform", originalPlatform);
    vi.restoreAllMocks();
});

async function importWithFlag(flag: string): Promise<EventEmitter> {
    const child = new EventEmitter();
    spawn.mockReturnValue(child);
    process.argv = [process.execPath, flag];

    await import("./squirrelhooks.js");

    return child;
}

describe("squirrelhooks", () => {
    it.each([
        ["--squirrel-install", "--createShortcut="],
        ["--squirrel-uninstall", "--removeShortcut="],
    ])("handles %s by updating shortcuts before quitting", async (flag, shortcutFlag) => {
        const child = await importWithFlag(flag);
        const target = path.basename(process.execPath);
        const updateExe = path.resolve(path.dirname(process.execPath), "..", "Update.exe");

        expect(spawn).toHaveBeenCalledWith(updateExe, [shortcutFlag + target], { detached: true });
        expect(quit).not.toHaveBeenCalled();
        expect(process.exit).toHaveBeenCalledWith(1);

        child.emit("close");
        await new Promise<void>((resolve) => setImmediate(resolve));

        expect(quit).toHaveBeenCalledOnce();
    });

    it.each(["--squirrel-updated", "--squirrel-obsolete"])("handles %s by quitting immediately", async (flag) => {
        await importWithFlag(flag);

        expect(spawn).not.toHaveBeenCalled();
        expect(quit).toHaveBeenCalledOnce();
        expect(process.exit).toHaveBeenCalledWith(1);
    });

    it("ignores Squirrel flags on unsupported platforms", async () => {
        Object.defineProperty(process, "platform", { value: "linux" });

        await importWithFlag("--squirrel-install");

        expect(spawn).not.toHaveBeenCalled();
        expect(quit).not.toHaveBeenCalled();
        expect(process.exit).not.toHaveBeenCalled();
    });
});
