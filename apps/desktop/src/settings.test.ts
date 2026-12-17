/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { handlers, storeState } = vi.hoisted(() => ({
    handlers: {} as Record<string, (ev: unknown, ...args: unknown[]) => Promise<unknown>>,
    storeState: { dataSaver: true, egressMode: "normal" } as Record<string, unknown>,
}));

vi.mock("electron", () => ({
    ipcMain: {
        handle: vi.fn((channel: string, fn: (ev: unknown, ...args: unknown[]) => Promise<unknown>) => {
            handlers[channel] = fn;
        }),
    },
}));

vi.mock("./tray.js", () => ({}));
vi.mock("./auto-launch.js", () => ({ AutoLaunch: {} }));
vi.mock("./store.js", () => ({
    default: {
        instance: {
            get: vi.fn((key: string) => storeState[key]),
            set: vi.fn((key: string, val: unknown) => {
                storeState[key] = val;
            }),
        },
    },
}));

describe("settings IPC security", () => {
    const trustedWc = { isDestroyed: () => false };
    const trustedEv = { sender: trustedWc, senderFrame: { url: "vector://vector/webapp/" } };

    beforeAll(async () => {
        await import("./settings.js");
    });

    beforeEach(() => {
        storeState.dataSaver = true;
        storeState.egressMode = "normal";
        global.mainWindow = { webContents: trustedWc } as never;
    });

    it("rejects setSettingValue from an untrusted sender or frame", async () => {
        await expect(
            handlers["setSettingValue"](
                { sender: trustedWc, senderFrame: { url: "https://attacker.example/" } },
                "Electron.dataSaver",
                false,
            ),
        ).rejects.toThrow("Invalid IPC sender");
        expect(storeState.dataSaver).toBe(true);
    });

    it("enforces strict-mode lock on Electron.dataSaver", async () => {
        storeState.egressMode = "strict";
        await expect(handlers["setSettingValue"](trustedEv, "Electron.dataSaver", false)).rejects.toThrow(
            "strict egress mode",
        );
        expect(storeState.dataSaver).toBe(true);
    });

    it("defaults getEgressMode to normal when unset or invalid and preserves valid modes", async () => {
        delete storeState.egressMode;
        expect(await handlers["getEgressMode"](trustedEv)).toBe("normal");
        storeState.egressMode = "bogus";
        expect(await handlers["getEgressMode"](trustedEv)).toBe("normal");
        storeState.egressMode = "warning";
        expect(await handlers["getEgressMode"](trustedEv)).toBe("warning");
        storeState.egressMode = "strict";
        expect(await handlers["getEgressMode"](trustedEv)).toBe("strict");
    });
});
