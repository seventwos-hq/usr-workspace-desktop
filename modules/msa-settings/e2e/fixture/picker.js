/*
Copyright 2026 Seventwos
SPDX-License-Identifier: AGPL-3.0-only
*/

import { createSupervisorPicker } from "./module.js";

const values = new Map([
    ["Electron.supervisorModel", "qwen3-0.6b"],
    ["Electron.supervisorEndpoint", "https://models.example/v1"],
]);
createSupervisorPicker(document.querySelector("#settings"), {
    getSettingValue: async (key) => values.get(key) ?? null,
    setSettingValue: async (key, value) => {
        if (value === null) values.delete(key);
        else values.set(key, value);
    },
});
