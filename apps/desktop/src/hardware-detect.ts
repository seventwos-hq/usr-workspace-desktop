/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { statfs } from "node:fs/promises";
import os from "node:os";

const GIB = 1024 ** 3;
export const LOW_DISK_THRESHOLD_BYTES = 6 * GIB;
export const MINIMUM_RAM_THRESHOLD_BYTES = 8 * GIB;
export const PRIMARY_RAM_THRESHOLD_BYTES = 16 * GIB;
export const PRIMARY_FREE_RAM_THRESHOLD_BYTES = 10 * GIB;

export type GpuBackend = "metal" | "cuda" | "vulkan" | "none";
export type ModelTier = "primary" | "fallback" | "disabled";
export type ModelTierOverride = "auto" | "primary" | "fallback";
export type HardwareStatusReason = "ok" | "fallback-active" | "below-minimum" | "low-disk" | "probe-failed";

export interface HardwareProbeInput {
    totalRamBytes: number;
    freeRamBytes: number;
    freeDiskBytes: number;
    gpuBackend: GpuBackend;
    override: ModelTierOverride;
}

export interface HardwareStatus {
    tier: ModelTier;
    detectedTier: ModelTier;
    effectiveTier: ModelTier;
    reason: HardwareStatusReason;
    overrideApplied: boolean;
    overrideRejected: boolean;
    totalRamBytes: number | null;
    freeRamBytes: number | null;
    freeDiskBytes: number | null;
    gpuBackend: GpuBackend | null;
    requirements: {
        minimumTotalRamBytes: number;
        primaryTotalRamBytes: number;
        primaryFreeRamBytes: number;
        minimumFreeDiskBytes: number;
    };
}

export interface HardwareProbeDependencies {
    totalmem(): number;
    freemem(): number;
    statfs(targetDir: string): Promise<{ bsize: number | bigint; bavail: number | bigint }>;
    platform(): NodeJS.Platform;
    arch(): string;
}

const defaultProbeDependencies: HardwareProbeDependencies = {
    totalmem: os.totalmem,
    freemem: os.freemem,
    statfs,
    platform: os.platform,
    arch: os.arch,
};

const HARDWARE_REQUIREMENTS = {
    minimumTotalRamBytes: MINIMUM_RAM_THRESHOLD_BYTES,
    primaryTotalRamBytes: PRIMARY_RAM_THRESHOLD_BYTES,
    primaryFreeRamBytes: PRIMARY_FREE_RAM_THRESHOLD_BYTES,
    minimumFreeDiskBytes: LOW_DISK_THRESHOLD_BYTES,
} as const;

function hardwareMetrics(input: HardwareProbeInput): Pick<
    HardwareStatus,
    "totalRamBytes" | "freeRamBytes" | "freeDiskBytes" | "gpuBackend" | "requirements"
> {
    return {
        totalRamBytes: input.totalRamBytes,
        freeRamBytes: input.freeRamBytes,
        freeDiskBytes: input.freeDiskBytes,
        gpuBackend: input.gpuBackend,
        requirements: HARDWARE_REQUIREMENTS,
    };
}

export function evaluateHardwareProbe(input: HardwareProbeInput): HardwareStatus {
    const safeBlock =
        input.freeDiskBytes < LOW_DISK_THRESHOLD_BYTES || input.totalRamBytes < MINIMUM_RAM_THRESHOLD_BYTES;
    const detectedTier: ModelTier = safeBlock
        ? "disabled"
        : input.totalRamBytes >= PRIMARY_RAM_THRESHOLD_BYTES &&
            (input.gpuBackend !== "none" || input.freeRamBytes >= PRIMARY_FREE_RAM_THRESHOLD_BYTES)
          ? "primary"
          : "fallback";
    const reason: HardwareStatusReason =
        input.freeDiskBytes < LOW_DISK_THRESHOLD_BYTES
            ? "low-disk"
            : input.totalRamBytes < MINIMUM_RAM_THRESHOLD_BYTES
              ? "below-minimum"
              : detectedTier === "primary"
                ? "ok"
                : "fallback-active";

    if (input.override === "auto" || safeBlock) {
        return {
            tier: detectedTier,
            detectedTier,
            effectiveTier: detectedTier,
            reason,
            overrideApplied: false,
            overrideRejected: input.override !== "auto" && safeBlock,
            ...hardwareMetrics(input),
        };
    }

    const effectiveTier: ModelTier = input.override;
    return {
        tier: effectiveTier,
        detectedTier,
        effectiveTier,
        reason,
        overrideApplied: effectiveTier !== detectedTier,
        overrideRejected: false,
        ...hardwareMetrics(input),
    };
}

export function isModelTierOverride(value: unknown): value is ModelTierOverride {
    return value === "auto" || value === "primary" || value === "fallback";
}

export async function detectHardwareProbe(
    targetDir: string,
    override: ModelTierOverride = "auto",
    dependencies: HardwareProbeDependencies = defaultProbeDependencies,
): Promise<HardwareStatus> {
    try {
        const [stats, totalRamBytes, freeRamBytes] = await Promise.all([
            dependencies.statfs(targetDir),
            Promise.resolve(dependencies.totalmem()),
            Promise.resolve(dependencies.freemem()),
        ]);
        const freeDiskBytes = Number(stats.bavail) * Number(stats.bsize);
        const gpuBackend: GpuBackend =
            dependencies.platform() === "darwin" && dependencies.arch() === "arm64" ? "metal" : "none";
        return evaluateHardwareProbe({ totalRamBytes, freeRamBytes, freeDiskBytes, gpuBackend, override });
    } catch {
        return {
            tier: "disabled",
            detectedTier: "disabled",
            effectiveTier: "disabled",
            reason: "probe-failed",
            overrideApplied: false,
            overrideRejected: override !== "auto",
            totalRamBytes: null,
            freeRamBytes: null,
            freeDiskBytes: null,
            gpuBackend: null,
            requirements: HARDWARE_REQUIREMENTS,
        };
    }
}
