/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { createHash } from "node:crypto";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
    assertNoRawBaseArtifacts,
    dispatchModelUpdate,
    dispatchS2InferRequest,
    getMaskedSupervisorApiKey,
    isMsaLocalSwitcherEnabled,
    maskSupervisorApiKey,
    setSupervisorApiKey,
    SUPERVISOR_API_KEY_SECRET,
    validateSupervisorEndpoint,
    validateSupervisorEndpointResolved,
    LocalInferenceError,
    OPENMDW_LICENSE_SPDX,
    verifySidecarLicenseNotice,
} from "./s2-infer-bridge.js";

describe("s2-infer-bridge", () => {
    const tempDirs: string[] = [];

    afterEach(async () => {
        await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
    });

    it("accepts only public HTTPS supervisor endpoints", () => {
        expect(validateSupervisorEndpoint("https://models.example.com/v1")).toBe("https://models.example.com/v1");
        for (const endpoint of [
            "http://models.example.com",
            "https://localhost",
            "https://dev.local",
            "https://service.internal",
            "https://127.0.0.1",
            "https://127.1",
            "https://2130706433",
            "https://0x7f.0.0.1",
            "https://0177.0.0.1",
            "https://10.0.0.1",
            "https://100.64.0.1",
            "https://169.254.1.1",
            "https://172.16.0.1",
            "https://192.168.1.1",
            "https://0.0.0.1",
            "https://224.0.0.1",
            "https://[::]",
            "https://[::1]",
            "https://[fc00::1]",
            "https://[fe80::1]",
            "https://[ff02::1]",
            "https://[::ffff:169.254.1.1]",
            "https://[::ffff:172.16.0.1]",
            "https://[::ffff:a9fe:101]",
            "https://[::ffff:0a00:1]",
            "https://[0:0:0:0:0:0:0:1]",
            "https://user:pass@models.example.com",
            "https://0x7f.1@10.0.0.1/v1",
            "https://10.0.0.1./v1",
            "https://255.255.255.255/v1",
            "https://192.0.0.1/v1",
            "https://198.18.0.1/v1",
            "https://240.0.0.1/v1",
            "https://[64:ff9b::7f00:1]/v1",
            "https://models.example.com:8443",
            "https://169.254.169.254/latest/meta-data",
        ]) {
            expect(() => validateSupervisorEndpoint(endpoint)).toThrow(LocalInferenceError);
        }
    });

    it("rejects DNS rebinding to blocked addresses", async () => {
        for (const address of ["10.0.0.1", "127.0.0.1"]) {
            const resolver = vi.fn().mockResolvedValue([{ address, family: 4 }]);
            await expect(validateSupervisorEndpointResolved("https://models.example/v1", resolver)).rejects.toThrow(
                LocalInferenceError,
            );
        }
    });

    it("fails closed on DNS errors and returns a validated pin", async () => {
        const failed = vi.fn().mockRejectedValue(new Error("dns detail"));
        await expect(validateSupervisorEndpointResolved("https://models.example/v1", failed)).rejects.toThrow(
            "Unable to resolve supervisor endpoint safely",
        );

        const resolver = vi.fn().mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
        await expect(validateSupervisorEndpointResolved("https://models.example/v1", resolver)).resolves.toEqual({
            endpoint: "https://models.example/v1",
            address: "8.8.8.8",
            family: 4,
        });
    });

    it("stores supervisor API keys only through the keychain and returns a mask", async () => {
        const store = {
            getSecret: vi.fn().mockResolvedValue("real-secret"),
            setSecret: vi.fn().mockResolvedValue(undefined),
            deleteSecret: vi.fn().mockResolvedValue(undefined),
        };
        await setSupervisorApiKey(store, "real-secret");
        expect(store.setSecret).toHaveBeenCalledWith(SUPERVISOR_API_KEY_SECRET, "real-secret");
        expect(await getMaskedSupervisorApiKey(store)).toBe(maskSupervisorApiKey("real-secret"));
        expect(maskSupervisorApiKey("real-secret")).not.toContain("real-secret");
        await setSupervisorApiKey(store, "  trimmed-secret  ");
        expect(store.setSecret).toHaveBeenLastCalledWith(SUPERVISOR_API_KEY_SECRET, "trimmed-secret");
        await setSupervisorApiKey(store, "");
        await setSupervisorApiKey(store, null);
        await setSupervisorApiKey(store, undefined);
        await setSupervisorApiKey(store, "   \t  ");
        expect(store.deleteSecret).toHaveBeenCalledTimes(4);
        await expect(setSupervisorApiKey(store, "bad\nkey")).rejects.toThrow("invalid");
        await expect(setSupervisorApiKey(store, "\u0000key\u0000")).rejects.toThrow("invalid");
        await expect(setSupervisorApiKey(store, "x".repeat(4097))).rejects.toThrow("invalid");
        store.getSecret.mockRejectedValueOnce(new Error("secret backend detail"));
        await expect(getMaskedSupervisorApiKey(store)).rejects.toThrow("Unable to read the supervisor API key");
    });

    it("fails closed for supervisor endpoints that cannot be DNS-pinned by the sidecar", async () => {
        const enabled = { features: { feature_msa_local_switcher: true } };
        const request = { action: "request", method: "models.list" } as const;
        const publicResolver = vi.fn().mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
        await expect(
            dispatchS2InferRequest("/tmp/unused", request, enabled, "https://models.example/v1", publicResolver),
        ).rejects.toThrow("Supervisor endpoint DNS pinning is unsupported by the sidecar");

        for (const address of ["127.0.0.1", "10.0.0.1", "169.254.169.254"]) {
            const blockedResolver = vi.fn().mockResolvedValue([{ address, family: 4 }]);
            await expect(
                dispatchS2InferRequest("/tmp/unused", request, enabled, "https://models.example/v1", blockedResolver),
            ).rejects.toThrow(LocalInferenceError);
        }
    });

    it("fails closed on cancel when a configured supervisor endpoint is unresolvable", async () => {
        const resolver = vi.fn().mockRejectedValue(new Error("DNS failure"));
        await expect(
            dispatchS2InferRequest(
                "/tmp/unused",
                { action: "cancel" },
                { features: { feature_msa_local_switcher: true } },
                "https://models.example/v1",
                resolver,
            ),
        ).rejects.toThrow("Unable to resolve supervisor endpoint safely");
        expect(resolver).toHaveBeenCalledOnce();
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

    it("dark-gates model updates unless feature_msa_local_switcher is explicitly true", async () => {
        await expect(
            dispatchModelUpdate("/tmp/unused", {}, { features: { feature_msa_local_switcher: false } }),
        ).rejects.toThrow("MSA local switcher is disabled by configuration");
    });

    it("reloads the sidecar against the activated and restored model roots during OTA updates", async () => {
        const userDataPath = "/tmp/s2-model-update";
        const dispatch = vi.fn().mockResolvedValue({ ok: true });
        const getSidecar = vi.fn(() => ({ dispatch }));
        const stopSidecar = vi.fn().mockResolvedValue(undefined);

        vi.doMock("./local-inference-bridge.js", async (importOriginal) => ({
            ...(await importOriginal<typeof import("./local-inference-bridge.js")>()),
            getLocalInferenceSidecar: getSidecar,
            stopLocalInferenceSidecar: stopSidecar,
        }));
        vi.doMock("./model-updater.js", () => ({
            ModelUpdater: class {
                public constructor(
                    private readonly options: {
                        root: string;
                        healthcheck: (modelRoot: string) => Promise<boolean>;
                        afterRollback?: (modelRoot: string) => Promise<void>;
                    },
                ) {}

                public async apply(manifest: { failHealthcheck?: boolean }): Promise<void> {
                    const modelRoot = path.join(this.options.root, "current");
                    if (manifest.failHealthcheck) {
                        dispatch.mockResolvedValueOnce({ ok: false });
                    }
                    if (!(await this.options.healthcheck(modelRoot))) {
                        await this.options.afterRollback?.(modelRoot);
                    }
                }
            },
        }));
        vi.resetModules();

        try {
            const { dispatchModelUpdate } = await import("./s2-infer-bridge.js");
            const modelRoot = path.join(userDataPath, "local-inference", "cache", "models", "ota", "current");

            await dispatchModelUpdate(userDataPath, {}, { features: { feature_msa_local_switcher: true } });
            expect(getSidecar).toHaveBeenCalledWith(userDataPath, modelRoot);

            getSidecar.mockClear();
            await dispatchModelUpdate(
                userDataPath,
                { failHealthcheck: true },
                { features: { feature_msa_local_switcher: true } },
            );
            expect(getSidecar).toHaveBeenCalledTimes(2);
            expect(getSidecar).toHaveBeenNthCalledWith(1, userDataPath, modelRoot);
            expect(getSidecar).toHaveBeenNthCalledWith(2, userDataPath, modelRoot);
            expect(stopSidecar).toHaveBeenCalledTimes(3);
        } finally {
            vi.doUnmock("./model-updater.js");
            vi.doUnmock("./local-inference-bridge.js");
            vi.resetModules();
        }
    });
    it("rejects raw base model weights and raw-base artifact names", () => {
        expect(() => assertNoRawBaseArtifacts(["s2-infer-bridge", "models.lock", "LICENSE", "NOTICE"])).not.toThrow();

        for (const bad of [
            "llama-3-8b.safetensors",
            "base.gguf",
            "weights.bin",
            "raw-base/model.json",
            "base_model.tar",
        ]) {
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
