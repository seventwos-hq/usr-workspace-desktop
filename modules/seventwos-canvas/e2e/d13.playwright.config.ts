/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import base from "./playwright.config";
export default {
    ...base,
    testMatch: "**/business-directory.spec.ts",
    webServer: {
        ...base.webServer,
        command: "pnpm exec vite --config vite.config.ts --port 4197 --strictPort",
        url: "http://127.0.0.1:4197/business-directory.html",
    },
    use: { ...base.use, baseURL: "http://127.0.0.1:4197" },
};
