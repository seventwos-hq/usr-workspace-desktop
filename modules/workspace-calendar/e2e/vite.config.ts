/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
export default defineConfig({ root: ".", plugins: [react()], resolve: { dedupe: ["react", "react-dom"] } });
