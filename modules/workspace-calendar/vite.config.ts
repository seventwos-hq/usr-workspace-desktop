/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { fileURLToPath } from "node:url";
import { mergeConfig } from "vite";
import react from "@vitejs/plugin-react";
import { importCSSSheet } from "@arcmantle/vite-plugin-import-css-sheet";
import baseConfig from "@element-hq/element-web-module-api/vite.base.ts";
export default mergeConfig(baseConfig, {
    resolve: { dedupe: ["react", "react-dom"] },
    build: {
        lib: {
            entry: fileURLToPath(import.meta.resolve("./src/index.ts")),
            name: "seventwos-workspace-calendar",
            fileName: "index",
            formats: ["es"],
        },
        rolldownOptions: {
            external: ["@seventwos/seventwos-canvas/registry"],
            output: {
                paths: {
                    "@seventwos/seventwos-canvas/registry": "../seventwos-canvas/lib/registry.js",
                },
            },
        },
    },
    plugins: [importCSSSheet(), react()],
});
