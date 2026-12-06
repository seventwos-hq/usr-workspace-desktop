/*
Copyright 2026 Seventwos.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import * as asar from "@electron/asar";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { prepareWebBundle } from "./prepare-web-bundle.ts";

const TEST_HOMESERVER = "https://qa.example.invalid";
const WELCOME_LOGO_SHA256 = "19f9ca9429fd1d65125935f00002a1a0927077c57421618db7aae5815c7e79e7";
const temporaryPaths: string[] = [];

afterEach(async () => {
    await Promise.all(
        temporaryPaths.splice(0).map((temporaryPath) => fs.rm(temporaryPath, { recursive: true, force: true })),
    );
});

async function packageConfig(variant: string, config?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const temporaryPath = await fs.mkdtemp(path.join(os.tmpdir(), "seventwos-webapp-"));
    temporaryPaths.push(temporaryPath);
    const webappDir = path.join(temporaryPath, "webapp");
    const asarPath = path.join(temporaryPath, "webapp.asar");
    await fs.mkdir(webappDir);
    await fs.writeFile(path.join(webappDir, "index.html"), "<!doctype html>", "utf8");
    const configPath = path.join(temporaryPath, "runtime-config.json");
    if (config) {
        await fs.writeFile(configPath, JSON.stringify(config), "utf8");
    }

    await prepareWebBundle(
        webappDir,
        config ? configPath : path.join(import.meta.dirname, "..", "seventwos.com", variant, "config.json"),
        asarPath,
    );

    return JSON.parse(asar.extractFile(asarPath, "config.json").toString("utf8")) as Record<string, unknown>;
}

describe("prepareWebBundle", () => {
    it("packages an injected runtime homeserver config without modifying source variants", async () => {
        const config = await packageConfig("release", {
            default_server_config: {
                "m.homeserver": {
                    base_url: TEST_HOMESERVER,
                },
            },
        });

        expect(config).toMatchObject({
            default_server_config: {
                "m.homeserver": {
                    base_url: TEST_HOMESERVER,
                },
            },
        });
    });

    it.each(["release", "preview"])(
        "does not pin the ordinary %s ASAR to the retained QA homeserver",
        async (variant) => {
            const config = await packageConfig(variant);

            expect(config).not.toHaveProperty("default_server_config.m.homeserver.base_url");
            expect(config).not.toHaveProperty("default_hs_url", TEST_HOMESERVER);
            expect(config).not.toHaveProperty("default_server_name", TEST_HOMESERVER);
            expect(JSON.stringify(config)).not.toContain(TEST_HOMESERVER);
        },
    );

    it.each(["release", "preview"])("packages the Seventwos welcome logo in the %s ASAR", async (variant) => {
        const config = await packageConfig(variant);
        const branding = config["branding"] as { auth_header_logo_url?: string };
        const prefix = "data:image/png;base64,";

        expect(branding.auth_header_logo_url).toMatch(new RegExp(`^${prefix}`));
        const logo = Buffer.from(branding.auth_header_logo_url!.slice(prefix.length), "base64");
        expect(createHash("sha256").update(logo).digest("hex")).toBe(WELCOME_LOGO_SHA256);
    });
});
