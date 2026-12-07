/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { fileURLToPath } from "node:url";
import { mergeConfig } from "vite";
import react from "@vitejs/plugin-react";
import { importCSSSheet } from "@arcmantle/vite-plugin-import-css-sheet";
import baseConfig from "@element-hq/element-web-module-api/vite.base.ts";
export default mergeConfig(baseConfig, {
    build: {
        lib: {
            entry: {
                index: fileURLToPath(import.meta.resolve("./src/index.tsx")),
                theme: fileURLToPath(import.meta.resolve("./src/theme.ts")),
                registry: fileURLToPath(import.meta.resolve("./src/registry/CanvasTabRegistry.ts")),
            },
            name: "seventwos-canvas",
            fileName: (_format, entryName) => `${entryName}.js`,
            formats: ["es"],
        },
    },
    plugins: [importCSSSheet(), react()],
});
