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

import {
    assertAcceptedBrandingHash,
    assertWebBranding,
    packageBrandingBytes,
    prepareWebBundle,
} from "./prepare-web-bundle.ts";

const TEST_HOMESERVER = "https://qa.example.invalid";
const WELCOME_LOGO_SHA256 = "8a1e52cac6aa62ce59b866750dedcb9eff3df713b7e584bae1e783c81f310ec3";
const temporaryPaths: string[] = [];
const PRODUCT_URL = "https://seventwos.com/";
const ELEMENT_PROMOTION_URLS = [
    "https://apps.apple.com/app/vector/id1083446067",
    "https://play.google.com/store/apps/details?id=im.vector.app",
    "https://f-droid.org/repository/browse/?fdid=im.vector.app",
    "https://apps.apple.com/app/element-x-secure-chat-call/id1631335820",
    "https://play.google.com/store/apps/details?id=io.element.android.x",
    "https://f-droid.org/packages/io.element.android.x",
    "https://workspace.seventwos.org",
    "https://element.io",
] as const;

interface BrandingManifest {
    surfaces: {
        target: "native" | "webapp";
        sourcePath: string;
        packagePaths: string[];
        sha256: string;
    }[];
    elementFingerprints: {
        packagePath: string;
        sha256: string;
    }[];
}

afterEach(async () => {
    await Promise.all(
        temporaryPaths.splice(0).map((temporaryPath) => fs.rm(temporaryPath, { recursive: true, force: true })),
    );
});

async function writeFixture(webappDir: string): Promise<void> {
    const manifest = JSON.parse(
        await fs.readFile(path.join(import.meta.dirname, "..", "branding", "manifest.json"), "utf8"),
    ) as BrandingManifest;
    for (const surface of manifest.surfaces.filter(({ target }) => target === "webapp")) {
        const ownedAsset = packageBrandingBytes(
            surface.sourcePath,
            await fs.readFile(path.join(import.meta.dirname, "..", "branding", surface.sourcePath)),
        );
        for (const relativePath of surface.packagePaths) {
            const outputPath = path.join(webappDir, relativePath);
            await fs.mkdir(path.dirname(outputPath), { recursive: true });
            await fs.writeFile(outputPath, ownedAsset);
        }
    }

    await fs.writeFile(
        path.join(webappDir, "index.html"),
        [
            "<!doctype html>",
            "<title>Element</title>",
            '<meta name="apple-mobile-web-app-title" content="Element">',
            '<meta name="application-name" content="Element">',
            '<meta property="og:image" content="https://app.element.io/themes/element/img/logos/opengraph.png" />',
            "<noscript>Sorry, Element requires JavaScript to be enabled.</noscript>",
        ].join("\n"),
    );
    await fs.writeFile(
        path.join(webappDir, "manifest.json"),
        JSON.stringify({
            name: "Element",
            short_name: "Element",
            related_applications: [{ platform: "play", id: "im.vector.app" }],
        }),
    );
    await fs.mkdir(path.join(webappDir, "i18n"), { recursive: true });
    await fs.writeFile(
        path.join(webappDir, "i18n", "en_EN.fixture.json"),
        JSON.stringify({ common: { misconfigured: "Your Element is misconfigured" } }),
    );
    await fs.writeFile(
        path.join(webappDir, "mobile_guide", "index.html"),
        [
            '<img src="./assets/element-logo.svg" alt="Element Logo" width="148px" height="32px">',
            '<a href="https://apps.apple.com/app/element-x-secure-chat-call/id1631335820">iOS</a>',
            '<a href="https://play.google.com/store/apps/details?id=io.element.android.x">Android</a>',
            '<a href="https://f-droid.org/packages/io.element.android.x">F-Droid</a>',
            '<a href="https://github.com/element-hq/element-web">Upstream source attribution</a>',
        ].join("\n"),
    );
    const staticPage =
        '<span class="mx_HomePage_logo"><svg fill="#0DBD8B"><path fill="#0DBD8B"/></svg></span>' +
        "<h2>Element can't load</h2>" +
        '<a href="https://apps.apple.com/app/vector/id1083446067">iOS</a>' +
        '<a href="https://play.google.com/store/apps/details?id=im.vector.app">Android</a>' +
        '<a href="https://f-droid.org/repository/browse/?fdid=im.vector.app">F-Droid</a>' +
        '<a href="https://element.io">Element footer</a>' +
        '<a href="https://github.com/element-hq/element-web">Upstream source attribution</a>';
    for (const relativePath of ["static/incompatible-browser.html", "static/unable-to-load.html"]) {
        const outputPath = path.join(webappDir, relativePath);
        await fs.mkdir(path.dirname(outputPath), { recursive: true });
        await fs.writeFile(outputPath, staticPage);
    }
}

function extractAsarFile(asarPath: string, relativePath: string): Buffer {
    return asar.extractFile(asarPath, relativePath.split("/").join(path.sep));
}

async function packageConfig(
    variant: string,
    config?: Record<string, unknown>,
): Promise<{ asarPath: string; config: Record<string, unknown>; webappDir: string }> {
    const temporaryPath = await fs.mkdtemp(path.join(os.tmpdir(), "seventwos-webapp-"));
    temporaryPaths.push(temporaryPath);
    const webappDir = path.join(temporaryPath, "webapp");
    const asarPath = path.join(temporaryPath, "webapp.asar");
    await fs.mkdir(webappDir);
    await writeFixture(webappDir);
    const configPath = path.join(temporaryPath, "runtime-config.json");
    if (config) {
        await fs.writeFile(configPath, JSON.stringify(config), "utf8");
    }

    await prepareWebBundle(
        webappDir,
        config ? configPath : path.join(import.meta.dirname, "..", "seventwos.com", variant, "config.json"),
        asarPath,
    );

    return {
        asarPath,
        config: JSON.parse(extractAsarFile(asarPath, "config.json").toString("utf8")) as Record<string, unknown>,
        webappDir,
    };
}

describe("prepareWebBundle", () => {
    it("packages an injected runtime homeserver config without modifying source variants", async () => {
        const { config } = await packageConfig("release", {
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
            const { config } = await packageConfig(variant);

            expect(config).not.toHaveProperty("default_server_config.m.homeserver.base_url");
            expect(config).not.toHaveProperty("default_hs_url", TEST_HOMESERVER);
            expect(config).not.toHaveProperty("default_server_name", TEST_HOMESERVER);
            expect(JSON.stringify(config)).not.toContain(TEST_HOMESERVER);
        },
    );

    it.each(["release", "preview"])("packages the Seventwos welcome logo in the %s ASAR", async (variant) => {
        const { config } = await packageConfig(variant);
        const branding = config["branding"] as { auth_header_logo_url?: string };
        const prefix = "data:image/png;base64,";

        expect(branding.auth_header_logo_url).toMatch(new RegExp(`^${prefix}`));
        const logo = Buffer.from(branding.auth_header_logo_url!.slice(prefix.length), "base64");
        expect(createHash("sha256").update(logo).digest("hex")).toBe(WELCOME_LOGO_SHA256);
    });

    it.each(["release", "preview"])("packages only owned branding assets in the %s ASAR", async (variant) => {
        const { asarPath } = await packageConfig(variant);
        const manifest = JSON.parse(
            await fs.readFile(path.join(import.meta.dirname, "..", "branding", "manifest.json"), "utf8"),
        ) as BrandingManifest;

        for (const surface of manifest.surfaces.filter(({ target }) => target === "webapp")) {
            for (const relativePath of surface.packagePaths) {
                const output = extractAsarFile(asarPath, relativePath);
                const actualHash = createHash("sha256").update(output).digest("hex");
                expect({ path: relativePath, hash: actualHash }).toEqual({ path: relativePath, hash: surface.sha256 });
            }
        }

        const index = extractAsarFile(asarPath, "index.html").toString("utf8");
        expect(index).not.toMatch(/<title>Element|content="Element"|app\.element\.io|Sorry, Element/);
        const webManifest = JSON.parse(extractAsarFile(asarPath, "manifest.json").toString("utf8")) as {
            name: string;
            short_name: string;
            related_applications?: unknown;
        };
        expect(webManifest).toMatchObject({ name: "Seventwos Workspace", short_name: "Seventwos" });
        expect(webManifest).not.toHaveProperty("related_applications");
        expect(extractAsarFile(asarPath, "i18n/en_EN.fixture.json").toString("utf8")).toContain(
            "Your Seventwos Workspace is misconfigured",
        );
        const mobileGuide = extractAsarFile(asarPath, "mobile_guide/index.html").toString("utf8");
        for (const url of ELEMENT_PROMOTION_URLS) {
            expect(mobileGuide).not.toContain(`href="${url}"`);
        }
        expect(mobileGuide).toContain(`href="${PRODUCT_URL}"`);
        expect(mobileGuide).toContain('href="https://github.com/element-hq/element-web"');

        for (const relativePath of ["static/incompatible-browser.html", "static/unable-to-load.html"]) {
            const html = extractAsarFile(asarPath, relativePath).toString("utf8");
            expect(html).toContain('alt="Seventwos Workspace"');
            expect(html).not.toContain("#0DBD8B");
            expect(html).not.toContain("Element");
            for (const url of ELEMENT_PROMOTION_URLS) {
                expect(html).not.toContain(`href="${url}"`);
            }
            expect(html).toContain(`href="${PRODUCT_URL}"`);
            expect(html).toContain('href="https://github.com/element-hq/element-web"');
        }
    });

    it("rejects a tampered customer-visible web package", async () => {
        const { webappDir } = await packageConfig("release");
        await fs.writeFile(path.join(webappDir, "vector-icons", "24.png"), "element-mark-restored");

        await expect(assertWebBranding(webappDir)).rejects.toThrow("Branded web package hash mismatch");
        await expect(
            prepareWebBundle(
                webappDir,
                path.join(import.meta.dirname, "..", "seventwos.com", "release", "config.json"),
                path.join(webappDir, "repackaged.asar"),
            ),
        ).rejects.toThrow("Unexpected customer-visible branding asset: vector-icons/24.png");
    });

    it("accepts an original Element package asset and replaces it through prepareWebBundle", async () => {
        const { webappDir } = await packageConfig("release");
        const relativePath = "vector-icons/24.png";
        const fixture = await fs.readFile(
            path.join(import.meta.dirname, "fixtures", "element-v1.12.35", "vector-icons-24.png"),
        );
        const manifest = JSON.parse(
            await fs.readFile(path.join(import.meta.dirname, "..", "branding", "manifest.json"), "utf8"),
        ) as BrandingManifest;
        const fingerprint = manifest.elementFingerprints.find((candidate) => candidate.packagePath === relativePath);
        const replacement = manifest.surfaces
            .filter(({ target }) => target === "webapp")
            .find(({ packagePaths }) => packagePaths.includes(relativePath));

        expect(createHash("sha256").update(fixture).digest("hex")).toBe(fingerprint?.sha256);
        expect(replacement).toBeDefined();
        await fs.writeFile(path.join(webappDir, relativePath), fixture);
        await prepareWebBundle(
            webappDir,
            path.join(import.meta.dirname, "..", "seventwos.com", "release", "config.json"),
            path.join(webappDir, "original-to-seventwos.asar"),
        );

        expect(
            createHash("sha256")
                .update(await fs.readFile(path.join(webappDir, relativePath)))
                .digest("hex"),
        ).toBe(replacement!.sha256);
    });

    it("rejects an unexpected third branding asset", () => {
        const upstreamHash = createHash("sha256").update("original-element-mark").digest("hex");
        const replacementHash = createHash("sha256").update("seventwos-mark").digest("hex");
        const unexpectedHash = createHash("sha256").update("unexpected-third-mark").digest("hex");

        expect(() => assertAcceptedBrandingHash(unexpectedHash, upstreamHash, replacementHash, "logo.png")).toThrow(
            "Unexpected customer-visible branding asset: logo.png",
        );
    });

    it("accepts an already-Seventwos deployment on a repeat packaging pass", async () => {
        const { webappDir } = await packageConfig("release");
        const outputPath = path.join(webappDir, "repeat.asar");

        await expect(
            prepareWebBundle(
                webappDir,
                path.join(import.meta.dirname, "..", "seventwos.com", "release", "config.json"),
                outputPath,
            ),
        ).resolves.toBeUndefined();
        await expect(assertWebBranding(webappDir)).resolves.toBeUndefined();
    });
});
