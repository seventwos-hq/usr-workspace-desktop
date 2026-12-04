/*
Copyright 2026 Seventwos.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import * as asar from "@electron/asar";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { prepareWebBundle } from "./prepare-web-bundle.ts";

const QA_HOMESERVER = "https://s2qa-616875c9ec7380a976836c22.southeastasia.cloudapp.azure.com";
const temporaryPaths: string[] = [];

afterEach(async () => {
    await Promise.all(
        temporaryPaths.splice(0).map((temporaryPath) => fs.rm(temporaryPath, { recursive: true, force: true })),
    );
});

async function packageConfig(variant: string): Promise<Record<string, unknown>> {
    const temporaryPath = await fs.mkdtemp(path.join(os.tmpdir(), "seventwos-webapp-"));
    temporaryPaths.push(temporaryPath);
    const webappDir = path.join(temporaryPath, "webapp");
    const asarPath = path.join(temporaryPath, "webapp.asar");
    await fs.mkdir(webappDir);
    await fs.writeFile(path.join(webappDir, "index.html"), "<!doctype html>", "utf8");

    await prepareWebBundle(
        webappDir,
        path.join(import.meta.dirname, "..", "seventwos.com", variant, "config.json"),
        asarPath,
    );

    return JSON.parse(asar.extractFile(asarPath, "config.json").toString("utf8")) as Record<string, unknown>;
}

describe("prepareWebBundle", () => {
    it("packages the retained QA homeserver in the QA ASAR", async () => {
        const config = await packageConfig("qa");

        expect(config).toMatchObject({
            default_server_config: {
                "m.homeserver": {
                    base_url: QA_HOMESERVER,
                },
            },
        });
    });

    it.each(["release", "preview"])(
        "does not pin the ordinary %s ASAR to the retained QA homeserver",
        async (variant) => {
            const config = await packageConfig(variant);

            expect(config).not.toHaveProperty("default_server_config.m.homeserver.base_url");
            expect(config).not.toHaveProperty("default_hs_url", QA_HOMESERVER);
            expect(config).not.toHaveProperty("default_server_name", QA_HOMESERVER);
            expect(JSON.stringify(config)).not.toContain(QA_HOMESERVER);
        },
    );
});
