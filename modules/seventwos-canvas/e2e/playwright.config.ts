/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { defineConfig } from "@playwright/test";
import { fileURLToPath } from "node:url";

const e2eDirectory = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
    testDir: ".",
    testMatch: "**/*.spec.ts",
    use: { headless: true, channel: "chromium" },
    webServer: {
        command: "pnpm exec vite --config vite.config.ts --port 4188 --strictPort",
        cwd: e2eDirectory,
        url: "http://127.0.0.1:4188/panel3.html",
        reuseExistingServer: false,
    },
});
