/*
Copyright 2026 Seventwos Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { fileURLToPath } from "node:url";
import { mergeConfig } from "vitest/config";
import baseConfig from "@element-hq/element-web-module-api/vite.base.ts";

export default mergeConfig(baseConfig, {
    build: {
        lib: {
            entry: fileURLToPath(import.meta.resolve("./src/index.ts")),
            name: "seventwos-workspace-module-small-ui-contracts",
            fileName: "index",
            formats: ["es"],
        },
    },
});
