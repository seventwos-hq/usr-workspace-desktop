#!/usr/bin/env node

/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

// Utility script to mimic yarn classic `link` behaviour
// to enable rapid development of libraries like matrix-js-sdk using symlinks/directory junctions
// reads .link-config file for DEPENDENCY=PATH values and removes those dependencies from node_modules,
// replacing them with a symlink/directory junction.
// This tool is a helpful substitute to `pnpm link` as that modifies the package.json & pnpm-lock.yaml files.

import * as fs from "node:fs/promises";
import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const configPath = path.join(__dirname, "..", ".link-config");
const nodeModulesPath = path.join(__dirname, "..", "node_modules");

export interface LinkConfigEntry {
    dependency: string;
    targetPath: string;
    directory?: string;
}

export function parseLinkConfigLine(line: string, lineNumber: number): LinkConfigEntry {
    const fields = line.split("=");
    const dependency = fields[0];
    const targetPath = fields.length === 3 ? fields[1] : fields.slice(1).join("=");
    const directory = fields.length === 3 ? fields[2] : undefined;

    if (fields.length < 2 || !dependency || !targetPath || (fields.length === 3 && !directory)) {
        throw new Error(
            `Invalid .link-config entry on line ${lineNumber}: expected DEPENDENCY=TARGET or DEPENDENCY=TARGET=DIRECTORY`,
        );
    }

    return { dependency, targetPath, directory };
}

async function main(): Promise<void> {
    if (process.env.PLAYWRIGHT_COMMON_DOCKER) return;

    const configFile = await fs.readFile(configPath, "utf-8");
    for (const [index, line] of configFile.trim().split("\n").entries()) {
        if (!line || line.startsWith("#")) continue;
        const { dependency, targetPath, directory: dir } = parseLinkConfigLine(line, index + 1);
        const nodeModules = dir ? path.join(dir, "node_modules") : nodeModulesPath;
        const dependencyPath = path.join(nodeModules, dependency);

        try {
            try {
                const stat = await fs.lstat(dependencyPath);
                console.log(`Existing is ${stat.isSymbolicLink() ? "symlink" : "directory"}`);
                if (stat.isSymbolicLink()) {
                    const linkPath = await fs.readlink(dependencyPath);
                    if (linkPath === targetPath) {
                        // already done
                        continue;
                    } else {
                        await fs.unlink(dependencyPath);
                    }
                } else {
                    await fs.rm(dependencyPath, { recursive: true });
                }
            } catch (e: any) {
                // fs.lstat throws ENOENT if the path doesn't exist (on Windows)
                if (e.code === "ENOENT") {
                    console.log("Received ENOENT error on dependency path - assuming it doesn't exist");
                } else {
                    throw e;
                }
            }

            console.log(`Linking ${dependency} to ${targetPath}`);
            await fs.symlink(targetPath, dependencyPath, "junction"); // use a junction type to avoid EPERM errors on Windows

            const pkgJson = JSON.parse(await fs.readFile(path.join(targetPath, "package.json"), "utf-8"));
            const pkgManager =
                pkgJson.devEngines?.packageManager?.name ?? pkgJson.packageManager?.split("@").at(0) ?? "yarn";
            // pnpm install may have wiped out the `node_modules` dir so we have to restore it
            execSync(`${pkgManager} install --ignore-scripts --frozen-lockfile`, {
                cwd: dependencyPath,
            });
        } catch (e) {
            console.error(`Failed to link ${dependency}`, e);
        }
    }
}

export function isMainModule(argvPath: string | undefined, moduleUrl: string): boolean {
    if (!argvPath) return false;

    try {
        return realpathSync(path.resolve(argvPath)) === realpathSync(fileURLToPath(moduleUrl));
    } catch {
        return false;
    }
}

if (isMainModule(process.argv[1], import.meta.url)) {
    try {
        await main();
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
    }
}
