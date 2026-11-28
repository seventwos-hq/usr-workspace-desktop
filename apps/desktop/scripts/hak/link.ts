/*
Copyright 2024 New Vector Ltd.
Copyright 2020 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import fsProm from "node:fs/promises";
import path from "node:path";

import type HakEnv from "./hakEnv.ts";
import { type DependencyInfo } from "./dep.ts";

export default async function link(hakEnv: HakEnv, moduleInfo: DependencyInfo): Promise<void> {
    const dependencyPath = path.join(hakEnv.projectRoot, "node_modules", moduleInfo.name);
    const moduleStats = await fsProm.stat(moduleInfo.moduleOutDir);
    if (!moduleStats.isDirectory()) {
        throw new Error(`Hak module output is not a directory: ${moduleInfo.moduleOutDir}`);
    }

    await fsProm.mkdir(path.dirname(dependencyPath), { recursive: true });
    await fsProm.rm(dependencyPath, { recursive: true, force: true });
    await fsProm.symlink(path.relative(path.dirname(dependencyPath), moduleInfo.moduleOutDir), dependencyPath, "junction");
}
