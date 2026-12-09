/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { importCSSSheet } from "@arcmantle/vite-plugin-import-css-sheet";
export default defineConfig({ plugins: [react(), importCSSSheet()], server: { port: 4174, host: "127.0.0.1" } });
