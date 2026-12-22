/*
Copyright 2026 Seventwos
SPDX-License-Identifier: AGPL-3.0-only
*/

import { createLocalAiSettings, createSupervisorPicker } from "./module.js";

const states = ["fallback-active", "below-minimum", "low-disk"];
let stateIndex = 0;

const values = new Map([
    ["Electron.supervisorModel", "remote-model-2026"],
    ["Electron.supervisorEndpoint", "https://models.example/v1"],
]);
const bridge = {
    getSettingValue: async (key) => values.get(key) ?? null,
    setSettingValue: async (key, value) => {
        if (value === null) values.delete(key);
        else values.set(key, value);
    },
    getS2InferHardwareStatus: async () => {
        const reason = states[stateIndex++ % states.length];
        return {
            tier: reason === "fallback-active" ? "fallback" : "disabled",
            detectedTier: reason === "fallback-active" ? "fallback" : "disabled",
            effectiveTier: reason === "fallback-active" ? "fallback" : "disabled",
            reason,
            overrideApplied: false,
            overrideRejected: false,
            totalRamBytes: reason === "below-minimum" ? 7.5 * 1024 ** 3 : 12 * 1024 ** 3,
            freeRamBytes: 5 * 1024 ** 3,
            freeDiskBytes: reason === "low-disk" ? 4.5 * 1024 ** 3 : 20 * 1024 ** 3,
            gpuBackend: "none",
            requirements: {
                minimumTotalRamBytes: 8 * 1024 ** 3,
                primaryTotalRamBytes: 16 * 1024 ** 3,
                primaryFreeRamBytes: 10 * 1024 ** 3,
                minimumFreeDiskBytes: 6 * 1024 ** 3,
            },
        };
    },
};
const root = document.querySelector("#settings");
createSupervisorPicker(root, bridge);
createLocalAiSettings(root, bridge);
