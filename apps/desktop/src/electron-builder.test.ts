/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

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
