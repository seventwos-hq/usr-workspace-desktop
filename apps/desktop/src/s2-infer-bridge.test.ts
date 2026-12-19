/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { createHash } from "node:crypto";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
    assertNoRawBaseArtifacts,
    dispatchS2InferRequest,
    isMsaLocalSwitcherEnabled,
    LocalInferenceError,
    OPENMDW_LICENSE_SPDX,
    verifySidecarLicenseNotice,
} from "./s2-infer-bridge.js";

describe("s2-infer-bridge", () => {
    const tempDirs: string[] = [];

    afterEach(async () => {
        await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
    });

    it("dark-gates MSA local switcher unless feature_msa_local_switcher is explicitly true", async () => {
        expect(isMsaLocalSwitcherEnabled(undefined)).toBe(false);
        expect(isMsaLocalSwitcherEnabled({ features: {} })).toBe(false);
        expect(isMsaLocalSwitcherEnabled({ features: { feature_msa_local_switcher: false } })).toBe(false);
        expect(isMsaLocalSwitcherEnabled({ features: { feature_msa_local_switcher: true } })).toBe(true);

        await expect(
            dispatchS2InferRequest(
                "/tmp/unused",
                { action: "request", method: "models.list" },
                { features: { feature_msa_local_switcher: false } },
            ),
        ).rejects.toThrow("MSA local switcher is disabled by configuration");

        await expect(
            dispatchS2InferRequest(
                "/tmp/unused",
                { action: "cancel" },
                { features: { feature_msa_local_switcher: false } },
            ),
        ).rejects.toThrow("MSA local switcher is disabled by configuration");

        await expect(
            dispatchS2InferRequest(
                "/tmp/unused",
                { action: "status" },
                { features: { feature_msa_local_switcher: false } },
            ),
        ).rejects.toThrow("MSA local switcher is disabled by configuration");
    });

    it("rejects raw base model weights and raw-base artifact names", () => {
        expect(() => assertNoRawBaseArtifacts(["s2-infer-bridge", "models.lock", "LICENSE", "NOTICE"])).not.toThrow();

        for (const bad of ["llama-3-8b.safetensors", "base.gguf", "weights.bin", "raw-base/model.json", "base_model.tar"]) {
            expect(() => assertNoRawBaseArtifacts([bad])).toThrow(LocalInferenceError);
        }
    });

    it("enforces SHA-256 and OpenMDW-1.1 on LICENSE and NOTICE sidecars", async () => {
        const dir = await mkdtemp(path.join(tmpdir(), "s2-infer-license-"));
        tempDirs.push(dir);

        const licenseBytes = Buffer.from(`Licensed under ${OPENMDW_LICENSE_SPDX}\n`, "utf8");
        const noticeBytes = Buffer.from("Seventwos s2-infer-bridge sidecar\n", "utf8");
        await writeFile(path.join(dir, "LICENSE"), licenseBytes);
        await writeFile(path.join(dir, "NOTICE"), noticeBytes);

        const manifest = {
            LICENSE: createHash("sha256").update(licenseBytes).digest("hex"),
            NOTICE: createHash("sha256").update(noticeBytes).digest("hex"),
        };

        await expect(verifySidecarLicenseNotice(dir, manifest)).resolves.toBeUndefined();

        await expect(
            verifySidecarLicenseNotice(dir, {
                ...manifest,
                NOTICE: "0".repeat(64),
            }),
        ).rejects.toThrow("Sidecar NOTICE SHA-256 mismatch");

        await writeFile(path.join(dir, "LICENSE"), Buffer.from("Apache-2.0\n", "utf8"));
        const apacheManifest = {
            LICENSE: createHash("sha256").update("Apache-2.0\n").digest("hex"),
            NOTICE: manifest.NOTICE,
        };
        await expect(verifySidecarLicenseNotice(dir, apacheManifest)).rejects.toThrow("OpenMDW-1.1");

        await rm(path.join(dir, "NOTICE"));
        await symlink(path.join(dir, "LICENSE"), path.join(dir, "NOTICE"));
        await expect(verifySidecarLicenseNotice(dir, apacheManifest)).rejects.toThrow("regular, non-symlink file");
    });
});
