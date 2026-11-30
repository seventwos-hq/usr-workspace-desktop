/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { importCSSSheet } from "@arcmantle/vite-plugin-import-css-sheet";
import { mergeConfig } from "vite";
import baseConfig from "@element-hq/element-web-module-api/vite.base.ts";
export default mergeConfig(baseConfig, {
    build: {
        lib: {
            entry: fileURLToPath(import.meta.resolve("./src/index.tsx")),
            name: "element-web-module-seventwos-viz",
            fileName: "index",
            formats: ["es"],
        },
    },
    plugins: [importCSSSheet(), react()],
});
