/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { defineConfig } from "@playwright/test";
export default defineConfig({
    testDir: ".",
    use: { baseURL: "http://localhost:4187", channel: "chromium" },
    webServer: {
        command: "pnpm exec vite --config vite.config.ts --port 4187",
        url: "http://localhost:4187/fixture.html",
        reuseExistingServer: true,
    },
});
