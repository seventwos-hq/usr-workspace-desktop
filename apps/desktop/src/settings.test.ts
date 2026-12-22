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

    it("validates and defaults Electron.modelTierOverride", async () => {
        delete storeState.modelTierOverride;
        expect(await handlers["getSettingValue"](trustedEv, "Electron.modelTierOverride")).toBe("auto");

        for (const value of ["auto", "primary", "fallback"]) {
            await handlers["setSettingValue"](trustedEv, "Electron.modelTierOverride", value);
            expect(await handlers["getSettingValue"](trustedEv, "Electron.modelTierOverride")).toBe(value);
        }

        await expect(handlers["setSettingValue"](trustedEv, "Electron.modelTierOverride", "invalid")).rejects.toThrow(
            "Electron.modelTierOverride",
        );
        storeState.modelTierOverride = "tampered";
        expect(await handlers["getSettingValue"](trustedEv, "Electron.modelTierOverride")).toBe("auto");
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

    it("reads, writes, clears, and validates Electron.msaModel", async () => {
        delete storeState.msaModel;
        expect(await handlers["getSettingValue"](trustedEv, "Electron.msaModel")).toBeNull();

        await handlers["setSettingValue"](trustedEv, "Electron.msaModel", "  msa-small-int8  ");
        expect(await handlers["getSettingValue"](trustedEv, "Electron.msaModel")).toBe("msa-small-int8");
        await handlers["setSettingValue"](trustedEv, "Electron.msaModel", "msa-medium-int8");
        expect(await handlers["getSettingValue"](trustedEv, "Electron.msaModel")).toBe("msa-medium-int8");

        await expect(handlers["setSettingValue"](trustedEv, "Electron.msaModel", "")).rejects.toThrow(
            "Electron.msaModel must be a non-empty string or null",
        );
        await expect(handlers["setSettingValue"](trustedEv, "Electron.msaModel", "bad\nmodel")).rejects.toThrow(
            "Electron.msaModel must be a non-empty string or null",
        );
        for (const forbidden of [
            "model.safetensors",
            "base.gguf",
            "../msa-small-int8",
            "dir/msa-small-int8",
            "dir\\msa-small-int8",
            ".hidden",
            "msa%2Dsmall-int8",
            "unknown-model",
        ]) {
            await expect(handlers["setSettingValue"](trustedEv, "Electron.msaModel", forbidden)).rejects.toThrow(
                TypeError,
            );
        }

        storeState.msaModel = "../tampered";
        expect(await handlers["getSettingValue"](trustedEv, "Electron.msaModel")).toBeNull();

        await expect(
            handlers["setSettingValue"](
                { sender: trustedWc, senderFrame: { url: "https://attacker.example/" } },
                "Electron.msaModel",
                "msa-small-int8",
            ),
        ).rejects.toThrow("Invalid IPC sender");

        await handlers["setSettingValue"](trustedEv, "Electron.msaModel", null);
        expect(await handlers["getSettingValue"](trustedEv, "Electron.msaModel")).toBeNull();
    });
});
