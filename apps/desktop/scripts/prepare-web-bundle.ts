#!/usr/bin/env node
/*
Copyright 2026 Seventwos.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import * as asar from "@electron/asar";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export async function prepareWebBundle(
    webappDir: string,
    configPath: string | undefined,
    outputPath: string,
): Promise<void> {
    if (configPath) {
        await fs.copyFile(configPath, path.join(webappDir, "config.json"));
    }
    await asar.createPackage(webappDir, outputPath);
}

async function main(): Promise<number> {
    const [, scriptPath, webappDir, configPath, outputPath, ...unexpected] = process.argv;
    if (unexpected.length > 0 || !scriptPath || !webappDir || !configPath || !outputPath) {
        console.error("Usage: prepare-web-bundle.ts <webapp-dir> <config.json> <output.asar>");
        return 1;
    }

    await prepareWebBundle(path.resolve(webappDir), path.resolve(configPath), path.resolve(outputPath));
    return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
    main()
        .then((code) => {
            process.exitCode = code;
        })
        .catch((error: unknown) => {
            console.error(error);
            process.exitCode = 1;
        });
}
