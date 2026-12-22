/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { fileURLToPath } from "node:url";
import { mergeConfig } from "vitest/config";
import baseConfig from "@element-hq/element-web-module-api/vite.base.ts";

export default mergeConfig(baseConfig, {
    build: {
        lib: {
            entry: {
                index: fileURLToPath(import.meta.resolve("./src/index.ts")),
                "supervisor-host": fileURLToPath(import.meta.resolve("./src/supervisor-host.ts")),
            },
            name: "seventwos-workspace-module-msa-settings",
            fileName: (_format, entryName) => `${entryName}.js`,
            formats: ["es"],
        },
    },
});
