#!/usr/bin/env node
/*
Copyright 2026 Seventwos.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import * as asar from "@electron/asar";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

interface BrandingSurface {
    target: "native" | "webapp";
    sourcePath: string;
    packagePaths: string[];
    sha256: string;
    replacementStatus: "replaced";
}

interface BrandingManifest {
    schemaVersion: 1;
    surfaces: BrandingSurface[];
    elementFingerprints: { packagePath: string; sha256: string }[];
}

export function assertAcceptedBrandingHash(
    actualSha256: string,
    upstreamSha256: string,
    replacementSha256: string,
    packagePathValue: string,
): void {
    if (actualSha256 !== upstreamSha256 && actualSha256 !== replacementSha256) {
        throw new Error(`Unexpected customer-visible branding asset: ${packagePathValue}`);
    }
}

export function packageBrandingBytes(relativePath: string, source: Buffer): Buffer {
    if (path.extname(relativePath).toLowerCase() !== ".svg") {
        return source;
    }
    return Buffer.from(source.toString("utf8").replace(/\r\n|\r|\n/g, "\r\n"));
}

const BRANDING_DIR = path.join(import.meta.dirname, "..", "branding");
const BRANDING_MANIFEST = path.join(BRANDING_DIR, "manifest.json");
const PRODUCT_NAME = "Seventwos Workspace";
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

function packagePath(root: string, relativePath: string): string {
    const result = path.resolve(root, relativePath);
    if (!result.startsWith(`${path.resolve(root)}${path.sep}`)) {
        throw new Error(`Branding package path escapes root: ${relativePath}`);
    }
    return result;
}

async function applyWebBrandingAssets(webappDir: string): Promise<void> {
    const manifest = await readBrandingManifest();
    const seenPackagePaths = new Set<string>();
    for (const surface of manifest.surfaces.filter(({ target }) => target === "webapp")) {
        if (surface.replacementStatus !== "replaced" || !surface.packagePaths.length) {
            throw new Error(`Unresolved branding surface: ${surface.sourcePath}`);
        }
        const sourcePath = packagePath(BRANDING_DIR, surface.sourcePath);
        const source = packageBrandingBytes(surface.sourcePath, await fs.readFile(sourcePath));
        const sourceHash = createHash("sha256").update(source).digest("hex");
        if (sourceHash !== surface.sha256) {
            throw new Error(`Branding asset hash mismatch: ${surface.sourcePath}`);
        }

        for (const relativePath of surface.packagePaths) {
            if (seenPackagePaths.has(relativePath)) {
                throw new Error(`Duplicate branding package path: ${relativePath}`);
            }
            seenPackagePaths.add(relativePath);
            const destination = packagePath(webappDir, relativePath);
            const upstreamFingerprint = manifest.elementFingerprints.find(
                (fingerprint) => fingerprint.packagePath === relativePath,
            );
            if (!upstreamFingerprint) {
                throw new Error(`Missing upstream branding fingerprint: ${relativePath}`);
            }
            const destinationHandle = await fs.open(destination, "r+");
            try {
                const destinationStat = await destinationHandle.stat();
                if (!destinationStat.isFile()) {
                    throw new Error(`Branding destination is not a file: ${relativePath}`);
                }
                const destinationContent = await destinationHandle.readFile();
                const destinationHash = createHash("sha256").update(destinationContent).digest("hex");
                assertAcceptedBrandingHash(
                    destinationHash,
                    upstreamFingerprint.sha256,
                    surface.sha256,
                    relativePath,
                );
                await destinationHandle.truncate(0);
                await destinationHandle.write(source, 0, source.length, 0);
            } finally {
                await destinationHandle.close();
            }
        }
    }
}

async function readBrandingManifest(): Promise<BrandingManifest> {
    const manifest = JSON.parse(await fs.readFile(BRANDING_MANIFEST, "utf8")) as BrandingManifest;
    if (
        manifest.schemaVersion !== 1 ||
        !Array.isArray(manifest.surfaces) ||
        !Array.isArray(manifest.elementFingerprints)
    ) {
        throw new Error("Invalid Seventwos branding manifest");
    }
    return manifest;
}

function replaceIfPresent(source: string, search: string | RegExp, replacement: string): string {
    return source.replace(search, replacement);
}

function replaceElementPromotionLinks(source: string): string {
    return ELEMENT_PROMOTION_URLS.reduce(
        (result, url) => result.replaceAll(`href="${url}"`, `href="${PRODUCT_URL}"`),
        source,
    );
}

async function applyWebBrandingMetadata(webappDir: string): Promise<void> {
    const indexPath = path.join(webappDir, "index.html");
    let index = await fs.readFile(indexPath, "utf8");
    index = replaceIfPresent(index, "<title>Element</title>", `<title>${PRODUCT_NAME}</title>`);
    index = replaceIfPresent(
        index,
        'name="apple-mobile-web-app-title" content="Element"',
        `name="apple-mobile-web-app-title" content="${PRODUCT_NAME}"`,
    );
    index = replaceIfPresent(
        index,
        'name="application-name" content="Element"',
        `name="application-name" content="${PRODUCT_NAME}"`,
    );
    index = replaceIfPresent(
        index,
        ">Sorry, Element requires JavaScript to be enabled.<",
        `>Sorry, ${PRODUCT_NAME} requires JavaScript to be enabled.<`,
    );
    index = replaceIfPresent(
        index,
        /<meta property="og:image" content="[^"]+" \/>/,
        '<meta property="og:image" content="themes/element/img/logos/opengraph.png" />',
    );
    index = replaceIfPresent(index, /^\s*<meta name="apple-itunes-app"[^>]+>\s*$/m, "");
    if (/<title>Element<\/title>|content="Element"|app\.element\.io|Sorry, Element/.test(index)) {
        throw new Error("Element branding remained in index.html");
    }
    await fs.writeFile(indexPath, index);

    const manifestPath = path.join(webappDir, "manifest.json");
    const webManifest = JSON.parse(await fs.readFile(manifestPath, "utf8")) as Record<string, unknown>;
    webManifest.name = PRODUCT_NAME;
    webManifest.short_name = "Seventwos";
    delete webManifest.related_applications;
    await fs.writeFile(manifestPath, `${JSON.stringify(webManifest, null, 4)}\n`);

    const mobileGuidePath = path.join(webappDir, "mobile_guide", "index.html");
    let mobileGuide = await fs.readFile(mobileGuidePath, "utf8");
    mobileGuide = replaceIfPresent(
        mobileGuide,
        'src="./assets/element-logo.svg" alt="Element Logo"',
        'src="./assets/element-logo.svg" alt="Seventwos Workspace"',
    );
    mobileGuide = replaceElementPromotionLinks(mobileGuide);
    if (ELEMENT_PROMOTION_URLS.some((url) => mobileGuide.includes(`href="${url}"`))) {
        throw new Error("Element promotion destination remained in mobile_guide/index.html");
    }
    await fs.writeFile(mobileGuidePath, mobileGuide);

    for (const relativePath of ["static/incompatible-browser.html", "static/unable-to-load.html"]) {
        const htmlPath = packagePath(webappDir, relativePath);
        let html = await fs.readFile(htmlPath, "utf8");
        const logo = /(<span class="mx_HomePage_logo">)[\s\S]*?(<\/span>)/;
        const brandedLogo =
            '<img src="../themes/element/img/logos/element-logo.svg" alt="Seventwos Workspace" width="42" height="42">';
        if (!logo.test(html)) {
            throw new Error(`Expected branding slot was not found in ${relativePath}`);
        }
        if (!html.includes("#0DBD8B")) {
            if (!html.includes(brandedLogo) || html.includes("Element")) {
                throw new Error(`Unexpected customer-visible branding markup: ${relativePath}`);
            }
        } else {
            html = html.replace(logo, `$1${brandedLogo}$2`);
            html = html.replaceAll("Element", PRODUCT_NAME);
            html = replaceIfPresent(html, /^\s*<meta name="apple-itunes-app"[^>]+>\s*$/m, "");
        }
        html = replaceElementPromotionLinks(html);
        await fs.writeFile(htmlPath, html);
    }

    const i18nDir = path.join(webappDir, "i18n");
    const englishLocales = (await fs.readdir(i18nDir)).filter(
        (name) => name === "en_EN.json" || (name.startsWith("en_EN.") && name.endsWith(".json")),
    );
    if (!englishLocales.length) {
        throw new Error("English webapp locale was not found");
    }
    for (const filename of englishLocales) {
        const localePath = path.join(i18nDir, filename);
        const locale = await fs.readFile(localePath, "utf8");
        await fs.writeFile(
            localePath,
            locale.replaceAll("Your Element is misconfigured", "Your Seventwos Workspace is misconfigured"),
        );
    }
}

export async function assertWebBranding(webappDir: string): Promise<void> {
    const manifest = await readBrandingManifest();
    const webSurfaces = manifest.surfaces.filter(({ target }) => target === "webapp");
    for (const surface of webSurfaces) {
        for (const relativePath of surface.packagePaths) {
            const output = await fs.readFile(packagePath(webappDir, relativePath));
            const outputHash = createHash("sha256").update(output).digest("hex");
            if (outputHash !== surface.sha256) {
                throw new Error(`Branded web package hash mismatch: ${relativePath}`);
            }
        }
    }

    for (const fingerprint of manifest.elementFingerprints.filter(({ packagePath }) =>
        webSurfaces.some((surface) => surface.packagePaths.includes(packagePath)),
    )) {
        const output = await fs.readFile(packagePath(webappDir, fingerprint.packagePath));
        if (createHash("sha256").update(output).digest("hex") === fingerprint.sha256) {
            throw new Error(`Element logo fingerprint remained in package: ${fingerprint.packagePath}`);
        }
    }

    const index = await fs.readFile(path.join(webappDir, "index.html"), "utf8");
    if (/<title>Element<\/title>|content="Element"|app\.element\.io|Sorry, Element/.test(index)) {
        throw new Error("Element branding remained in index.html");
    }
    const webManifest = JSON.parse(await fs.readFile(path.join(webappDir, "manifest.json"), "utf8")) as Record<
        string,
        unknown
    >;
    if (
        webManifest.name !== PRODUCT_NAME ||
        webManifest.short_name !== "Seventwos" ||
        "related_applications" in webManifest
    ) {
        throw new Error("Element branding remained in manifest.json");
    }

    const mobileGuide = await fs.readFile(path.join(webappDir, "mobile_guide", "index.html"), "utf8");
    if (/alt="Element Logo"/.test(mobileGuide)) {
        throw new Error("Element branding remained in mobile_guide/index.html");
    }
    for (const relativePath of ["static/incompatible-browser.html", "static/unable-to-load.html"]) {
        const html = await fs.readFile(packagePath(webappDir, relativePath), "utf8");
        if (/#0DBD8B|\bElement\b/.test(html) || ELEMENT_PROMOTION_URLS.some((url) => html.includes(`href="${url}"`))) {
            throw new Error(`Element branding remained in ${relativePath}`);
        }
    }
    const verifiedMobileGuide = await fs.readFile(path.join(webappDir, "mobile_guide", "index.html"), "utf8");
    if (ELEMENT_PROMOTION_URLS.some((url) => verifiedMobileGuide.includes(`href="${url}"`))) {
        throw new Error("Element promotion destination remained in mobile_guide/index.html");
    }
    const i18nDir = path.join(webappDir, "i18n");
    for (const filename of (await fs.readdir(i18nDir)).filter(
        (name) => name === "en_EN.json" || (name.startsWith("en_EN.") && name.endsWith(".json")),
    )) {
        const locale = await fs.readFile(path.join(i18nDir, filename), "utf8");
        if (locale.includes("Your Element is misconfigured")) {
            throw new Error(`Element branding remained in i18n/${filename}`);
        }
    }
}

export async function prepareWebBundle(
    webappDir: string,
    configPath: string | undefined,
    outputPath: string,
): Promise<void> {
    if (configPath) {
        await fs.copyFile(configPath, path.join(webappDir, "config.json"));
    }
    await applyWebBrandingAssets(webappDir);
    await applyWebBrandingMetadata(webappDir);
    await assertWebBranding(webappDir);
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
