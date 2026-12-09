/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { defineConfig } from "@playwright/test";
export default defineConfig({
    testDir: ".",
    testMatch: "**/*.spec.ts",
    use: { headless: true, channel: "chromium" },
    webServer: {
        command: "pnpm exec vite --config vite.config.ts --port 4186 --strictPort",
        url: "http://127.0.0.1:4186/panel3.html",
        reuseExistingServer: false,
    },
});
