/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";

import {
    detectHardwareProbe,
    evaluateHardwareProbe,
    isModelTierOverride,
    type HardwareProbeInput,
} from "./hardware-detect.js";

const GIB = 1024 ** 3;
const base: HardwareProbeInput = {
    totalRamBytes: 16 * GIB,
    freeRamBytes: 10 * GIB,
    freeDiskBytes: 20 * GIB,
    gpuBackend: "none",
    override: "auto",
};

function evaluate(overrides: Partial<HardwareProbeInput> = {}) {
    return evaluateHardwareProbe({ ...base, ...overrides });
}

describe("evaluateHardwareProbe", () => {
    it("detects primary hardware", () => {
        expect(evaluate()).toMatchObject({ tier: "primary", reason: "ok", overrideApplied: false });
        expect(evaluate({ freeRamBytes: 4 * GIB, gpuBackend: "cuda" })).toMatchObject({
            tier: "primary",
            reason: "ok",
        });
    });

    it("detects fallback-active hardware", () => {
        expect(evaluate({ totalRamBytes: 12 * GIB })).toMatchObject({
            tier: "fallback",
            reason: "fallback-active",
        });
        expect(evaluate({ freeRamBytes: 9 * GIB })).toMatchObject({
            tier: "fallback",
            reason: "fallback-active",
        });
    });

    it("disables hardware below the minimum RAM", () => {
        expect(evaluate({ totalRamBytes: 8 * GIB - 1 })).toMatchObject({
            tier: "disabled",
            reason: "below-minimum",
        });
    });

    it("fails safely on low disk even when RAM is primary-capable", () => {
        expect(evaluate({ freeDiskBytes: 6 * GIB - 1, gpuBackend: "metal" })).toMatchObject({
            tier: "disabled",
            reason: "low-disk",
        });
    });

    it("supports auto, primary, and fallback overrides", () => {
        expect(evaluate({ totalRamBytes: 12 * GIB, override: "auto" })).toMatchObject({
            detectedTier: "fallback",
            effectiveTier: "fallback",
            overrideApplied: false,
        });
        expect(evaluate({ totalRamBytes: 12 * GIB, override: "primary" })).toMatchObject({
            detectedTier: "fallback",
            effectiveTier: "primary",
            overrideApplied: true,
        });
        expect(evaluate({ override: "fallback" })).toMatchObject({
            detectedTier: "primary",
            effectiveTier: "fallback",
            overrideApplied: true,
        });
    });

    it.each(["primary", "fallback"] as const)("rejects %s override on unsafe hardware", (override) => {
        expect(evaluate({ override, totalRamBytes: 4 * GIB })).toMatchObject({
            tier: "disabled",
            effectiveTier: "disabled",
            reason: "below-minimum",
            overrideRejected: true,
        });
    });

    it.each(["", "PRIMARY", "unknown", null, 1])("rejects invalid override %j", (value) => {
        expect(isModelTierOverride(value)).toBe(false);
    });
});

describe("detectHardwareProbe", () => {
    it("fails closed when statfs fails", async () => {
        const statfs = vi.fn().mockRejectedValue(new Error("unavailable"));
        await expect(
            detectHardwareProbe("/models", "primary", {
                totalmem: () => 32 * GIB,
                freemem: () => 20 * GIB,
                statfs,
                platform: () => "darwin",
                arch: () => "arm64",
            }),
        ).resolves.toEqual({
            tier: "disabled",
            detectedTier: "disabled",
            effectiveTier: "disabled",
            reason: "probe-failed",
            overrideApplied: false,
            overrideRejected: true,
            totalRamBytes: null,
            freeRamBytes: null,
            freeDiskBytes: null,
            gpuBackend: null,
            requirements: {
                minimumTotalRamBytes: 8 * GIB,
                primaryTotalRamBytes: 16 * GIB,
                primaryFreeRamBytes: 10 * GIB,
                minimumFreeDiskBytes: 6 * GIB,
            },
        });
        expect(statfs).toHaveBeenCalledWith("/models");
    });

    it("uses injected OS and disk values", async () => {
        await expect(
            detectHardwareProbe("/models", "auto", {
                totalmem: () => 32 * GIB,
                freemem: () => 12 * GIB,
                statfs: vi.fn().mockResolvedValue({ bsize: 1024, bavail: 20 * 1024 ** 2 }),
                platform: () => "darwin",
                arch: () => "arm64",
            }),
        ).resolves.toMatchObject({ tier: "primary", reason: "ok" });
    });
});
