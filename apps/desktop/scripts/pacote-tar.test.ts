/*
Copyright 2026 Seventwos.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import pacote from "pacote";
import * as tar from "tar";
import { afterEach, describe, expect, it } from "vitest";
import { parseDocument } from "yaml";

const temporaryPaths: string[] = [];
const desktopRoot = path.join(import.meta.dirname, "..");
const workspaceRoot = path.join(desktopRoot, "..", "..");

afterEach(async () => {
    await Promise.all(
        temporaryPaths.splice(0).map((temporaryPath) => fs.rm(temporaryPath, { recursive: true, force: true })),
    );
});

describe("pacote tar compatibility", () => {
    it("extracts a local tarball with its resolved tar dependency", async () => {
        const temporaryPath = await fs.mkdtemp(path.join(os.tmpdir(), "desktop-pacote-"));
        temporaryPaths.push(temporaryPath);
        const source = path.join(temporaryPath, "package");
        const archive = path.join(temporaryPath, "package.tgz");
        const destination = path.join(temporaryPath, "extracted");
        await fs.mkdir(source);
        await fs.writeFile(path.join(source, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0" }));
        await fs.writeFile(path.join(source, "index.js"), "export default 42;\n");
        await tar.create({ cwd: temporaryPath, file: archive, gzip: true }, ["package"]);

        await expect(pacote.extract(`file:${archive}`, destination)).resolves.toBeDefined();
        await expect(fs.readFile(path.join(destination, "index.js"), "utf8")).resolves.toBe("export default 42;\n");
    });

    it("keeps pacote on tar 7 without overriding its compatible range", async () => {
        const [workspace, lockfile] = await Promise.all([
            fs.readFile(path.join(workspaceRoot, "pnpm-workspace.yaml"), "utf8"),
            fs.readFile(path.join(workspaceRoot, "pnpm-lock.yaml"), "utf8"),
        ]);
        const overrides = parseDocument(workspace).toJSON().overrides as Record<string, unknown>;

        expect(overrides).not.toHaveProperty("tar@<8.0.0");
        expect(lockfile).toMatch(/pacote@22\.0\.1[\s\S]*?tar: 7\.5\.\d+/);
    });
});
