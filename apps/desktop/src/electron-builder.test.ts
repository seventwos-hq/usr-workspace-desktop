/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const signingEnvironment = [
    "AZURE_SIGNING_ENDPOINT",
    "AZURE_SIGNING_ACCOUNT",
    "AZURE_SIGNING_PROFILE",
    "AZURE_SIGNING_PUBLISHER_NAME",
    "SEVENTWOS_WORKSPACE_SIGNTOOL_SUBJECT_NAME",
    "SEVENTWOS_WORKSPACE_SIGNTOOL_THUMBPRINT",
    "ED_SIGNTOOL_SUBJECT_NAME",
    "ED_SIGNTOOL_THUMBPRINT",
] as const;
const originalEnvironment = Object.fromEntries(signingEnvironment.map((name) => [name, process.env[name]]));

const loadConfig = async (): Promise<(typeof import("../electron-builder.js"))["default"]> => {
    vi.resetModules();
    return (await import("../electron-builder.js")).default;
};

beforeEach(() => {
    for (const name of signingEnvironment) {
        delete process.env[name];
    }
});

afterEach(() => {
    vi.restoreAllMocks();
});

afterAll(() => {
    for (const [name, value] of Object.entries(originalEnvironment)) {
        if (value === undefined) {
            delete process.env[name];
        } else {
            process.env[name] = value;
        }
    }
});

describe("electron-builder Windows signing", () => {
    it("uses the owned Seventwos installer splash", async () => {
        const config = await loadConfig();

        expect(config.squirrelWindows?.loadingGif).toBe("build/install-spinner.gif");
    });

    it("packages the complete AGPL notice and source-offer set", async () => {
        const config = await loadConfig();

        expect(config.extraResources).toEqual(
            expect.arrayContaining(
                ["LICENSE-AGPL-3.0", "NOTICE", "THIRD_PARTY_NOTICES.md", "SOURCE_OFFER.md"].map((filename) => ({
                    from: `../../${filename}`,
                    to: filename,
                })),
            ),
        );
    });

    it("keeps unsigned builds free of signing configuration", async () => {
        const config = await loadConfig();

        expect(config.win.azureSignOptions).toBeUndefined();
        expect(config.win.signtoolOptions).toBeUndefined();
        expect(config.extraMetadata.electron_windows_cert_sn).toBeUndefined();
    });

    it("maps Azure Artifact Signing options exactly", async () => {
        process.env.AZURE_SIGNING_ENDPOINT = "https://jpe.codesigning.azure.net/";
        process.env.AZURE_SIGNING_ACCOUNT = "s2-artifact-signing";
        process.env.AZURE_SIGNING_PROFILE = "s2-desktop-public-v1";
        process.env.AZURE_SIGNING_PUBLISHER_NAME = "Seventwos Pte Ltd";

        const config = await loadConfig();

        expect(config.win.azureSignOptions).toEqual({
            endpoint: "https://jpe.codesigning.azure.net/",
            codeSigningAccountName: "s2-artifact-signing",
            certificateProfileName: "s2-desktop-public-v1",
            publisherName: "Seventwos Pte Ltd",
            fileDigest: "SHA256",
            timestampRfc3161: "http://timestamp.acs.microsoft.com",
            timestampDigest: "SHA256",
        });
        expect(config.win.signtoolOptions).toBeUndefined();
        expect(config.extraMetadata.electron_windows_cert_sn).toBe("Seventwos Pte Ltd");
    });

    it("fails rather than silently downgrading partial Azure configuration", async () => {
        process.env.AZURE_SIGNING_ENDPOINT = "https://jpe.codesigning.azure.net/";

        await expect(loadConfig()).rejects.toThrow(
            "Incomplete Azure Artifact Signing configuration; missing: codeSigningAccountName, certificateProfileName, publisherName",
        );
    });

    it("preserves explicitly configured legacy signing without Azure options", async () => {
        process.env.AZURE_SIGNING_ENDPOINT = "https://jpe.codesigning.azure.net/";
        process.env.SEVENTWOS_WORKSPACE_SIGNTOOL_SUBJECT_NAME = "Legacy Publisher";
        process.env.SEVENTWOS_WORKSPACE_SIGNTOOL_THUMBPRINT = "ABC123";

        const config = await loadConfig();

        expect(config.win.azureSignOptions).toBeUndefined();
        expect(config.win.signtoolOptions).toEqual({
            signingHashAlgorithms: ["sha256"],
            certificateSubjectName: "Legacy Publisher",
            certificateSha1: "ABC123",
        });
        expect(config.extraMetadata.electron_windows_cert_sn).toBe("Legacy Publisher");
    });
});

describe("injectPackagedTrustAnchors", () => {
    const resourceKey = createHash("sha256").update("unit test resource key").digest("hex");
    const otherResourceKey = createHash("sha256").update("other unit test resource key").digest("hex");
    const modelKey = createHash("sha256").update("unit test model pin key").digest("hex");
    let appDir: string;

    beforeEach(async () => {
        appDir = await mkdtemp(path.join(tmpdir(), "s2-trust-anchor-"));
        await mkdir(path.join(appDir, "local-inference"));
        await mkdir(path.join(appDir, "lib"));
        await writeFile(
            path.join(appDir, "local-inference", "resources.json"),
            JSON.stringify({
                format: "s2-desktop-resources-v1",
                modelPinPublicKey: modelKey,
                sidecarCommit: "ddb16abece721bcde89620e486bb102dd68ed60a",
            }),
        );
        await writeFile(
            path.join(appDir, "lib", "local-inference-bridge.js"),
            'export const PACKAGED_RESOURCE_PUBLIC_KEY = "";\nexport const PACKAGED_MODEL_PIN_PUBLIC_KEY = "";\n',
        );
    });

    afterEach(async () => {
        await rm(appDir, { recursive: true, force: true });
    });

    it("reads local-inference/resources.json and succeeds idempotently when both keys match", async () => {
        const { injectPackagedTrustAnchors } = await import("../electron-builder.js");
        const env = {
            PACKAGED_RESOURCE_PUBLIC_KEY: resourceKey,
            PACKAGED_MODEL_PIN_PUBLIC_KEY: modelKey,
        };

        await injectPackagedTrustAnchors(appDir, env);
        const firstPass = await readFile(path.join(appDir, "lib", "local-inference-bridge.js"), "utf8");
        expect(firstPass).toContain(`export const PACKAGED_RESOURCE_PUBLIC_KEY = "${resourceKey}";`);
        expect(firstPass).toContain(`export const PACKAGED_MODEL_PIN_PUBLIC_KEY = "${modelKey}";`);

        // Second pass (macOS build:universal) must succeed idempotently.
        await injectPackagedTrustAnchors(appDir, env);
        const secondPass = await readFile(path.join(appDir, "lib", "local-inference-bridge.js"), "utf8");
        expect(secondPass).toBe(firstPass);
    });

    it("rejects mismatched already-injected keys, partial injections, duplicates, and placeholder keys", async () => {
        const { injectPackagedTrustAnchors } = await import("../electron-builder.js");
        const bundlePath = path.join(appDir, "lib", "local-inference-bridge.js");

        await expect(
            injectPackagedTrustAnchors(appDir, {
                PACKAGED_RESOURCE_PUBLIC_KEY: "0".repeat(64),
                PACKAGED_MODEL_PIN_PUBLIC_KEY: modelKey,
            }),
        ).rejects.toThrow("64 lowercase");

        await injectPackagedTrustAnchors(appDir, {
            PACKAGED_RESOURCE_PUBLIC_KEY: resourceKey,
            PACKAGED_MODEL_PIN_PUBLIC_KEY: modelKey,
        });

        await expect(
            injectPackagedTrustAnchors(appDir, {
                PACKAGED_RESOURCE_PUBLIC_KEY: otherResourceKey,
                PACKAGED_MODEL_PIN_PUBLIC_KEY: modelKey,
            }),
        ).rejects.toThrow("mismatched");

        await writeFile(
            bundlePath,
            `export const PACKAGED_RESOURCE_PUBLIC_KEY = "${resourceKey}";\nexport const PACKAGED_MODEL_PIN_PUBLIC_KEY = "";\n`,
        );
        await expect(
            injectPackagedTrustAnchors(appDir, {
                PACKAGED_RESOURCE_PUBLIC_KEY: resourceKey,
                PACKAGED_MODEL_PIN_PUBLIC_KEY: modelKey,
            }),
        ).rejects.toThrow("partially injected");

        await writeFile(
            bundlePath,
            `export const PACKAGED_RESOURCE_PUBLIC_KEY = "${resourceKey}";\nexport const PACKAGED_RESOURCE_PUBLIC_KEY = "${resourceKey}";\nexport const PACKAGED_MODEL_PIN_PUBLIC_KEY = "${modelKey}";\n`,
        );
        await expect(
            injectPackagedTrustAnchors(appDir, {
                PACKAGED_RESOURCE_PUBLIC_KEY: resourceKey,
                PACKAGED_MODEL_PIN_PUBLIC_KEY: modelKey,
            }),
        ).rejects.toThrow("missing or ambiguous");
    });

    it("omits local-inference extraResources when absent and skips trust-anchor injection in beforeBuild only when local-inference is absent", async () => {
        const config = await loadConfig();
        expect(config.extraResources).not.toEqual(
            expect.arrayContaining([{ from: "local-inference", to: "local-inference" }]),
        );

        const prevResourceKey = process.env.PACKAGED_RESOURCE_PUBLIC_KEY;
        const prevModelKey = process.env.PACKAGED_MODEL_PIN_PUBLIC_KEY;
        delete process.env.PACKAGED_RESOURCE_PUBLIC_KEY;
        delete process.env.PACKAGED_MODEL_PIN_PUBLIC_KEY;

        const beforeBuild = config.beforeBuild;
        if (typeof beforeBuild !== "function") {
            throw new Error("Expected beforeBuild hook function");
        }

        try {
            const noSidecarDir = await mkdtemp(path.join(tmpdir(), "s2-no-sidecar-"));
            try {
                await writeFile(path.join(noSidecarDir, "webapp.asar"), "stub");
                await expect(
                    beforeBuild({ appDir: noSidecarDir } as Parameters<typeof beforeBuild>[0]),
                ).resolves.toBe(true);
            } finally {
                await rm(noSidecarDir, { recursive: true, force: true });
            }

            await writeFile(path.join(appDir, "webapp.asar"), "stub");
            await expect(
                beforeBuild({ appDir } as Parameters<typeof beforeBuild>[0]),
            ).rejects.toThrow("PACKAGED_RESOURCE_PUBLIC_KEY");
        } finally {
            if (prevResourceKey === undefined) {
                delete process.env.PACKAGED_RESOURCE_PUBLIC_KEY;
            } else {
                process.env.PACKAGED_RESOURCE_PUBLIC_KEY = prevResourceKey;
            }
            if (prevModelKey === undefined) {
                delete process.env.PACKAGED_MODEL_PIN_PUBLIC_KEY;
            } else {
                process.env.PACKAGED_MODEL_PIN_PUBLIC_KEY = prevModelKey;
            }
        }
    });
});
