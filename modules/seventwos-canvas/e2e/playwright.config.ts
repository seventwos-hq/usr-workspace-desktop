/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { defineConfig } from "@playwright/test";
export default defineConfig({
    testDir: ".",
    testMatch: "memory-docs.spec.ts",
    use: { headless: true, channel: "chromium" },
    webServer: {
        command: "pnpm exec vite --config vite.config.ts",
        url: "http://127.0.0.1:4174/fixture.html",
        reuseExistingServer: true,
    },
});
