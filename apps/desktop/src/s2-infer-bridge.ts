/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";

import {
    getLocalInferenceSidecar,
    LocalInferenceError,
    LocalInferenceSidecar,
    PACKAGED_MODEL_PIN_PUBLIC_KEY,
    PACKAGED_RESOURCE_PUBLIC_KEY,
    PINNED_SIDECAR_COMMIT,
    resolveLocalInferenceCacheDir,
    sanitizeLocalInferenceError,
    stopLocalInferenceSidecar,
    verifyLocalInferenceResources,
    type LocalInferenceConfig,
    type LocalInferenceRequest,
    type LocalInferenceStatus,
    type VerifiedLocalInferenceResources,
} from "./local-inference-bridge.js";

export {
    getLocalInferenceSidecar,
    LocalInferenceError,
    LocalInferenceSidecar,
    PACKAGED_MODEL_PIN_PUBLIC_KEY,
    PACKAGED_RESOURCE_PUBLIC_KEY,
    PINNED_SIDECAR_COMMIT,
    resolveLocalInferenceCacheDir,
    sanitizeLocalInferenceError,
    stopLocalInferenceSidecar,
    verifyLocalInferenceResources,
    type LocalInferenceConfig,
    type LocalInferenceRequest,
    type LocalInferenceStatus,
    type VerifiedLocalInferenceResources,
};

export const OPENMDW_LICENSE_SPDX = "OpenMDW-1.1";
export const SIDECAR_LICENSE_FILES = ["LICENSE", "NOTICE"] as const;
export const RAW_BASE_WEIGHT_EXTENSIONS = [
    ".safetensors",
    ".gguf",
    ".bin",
    ".pt",
    ".pth",
    ".ckpt",
    ".onnx",
] as const;

const HEX_SHA256_RE = /^[0-9a-f]{64}$/i;
const RAW_BASE_NAME_RE = /(?:^|[/\\_-])(raw[-_]?base|base[-_]?model)(?:$|[/\\._-])/i;

export function isMsaLocalSwitcherEnabled(config?: { features?: Record<string, unknown> }): boolean {
    return config?.features?.feature_msa_local_switcher === true;
}

export function assertNoRawBaseArtifacts(entries: Iterable<string>): void {
    for (const rawEntry of entries) {
        const entry = rawEntry.trim();
        if (!entry) continue;
        const lower = entry.toLowerCase();
        if (RAW_BASE_WEIGHT_EXTENSIONS.some((ext) => lower.endsWith(ext)) || RAW_BASE_NAME_RE.test(lower)) {
            throw new LocalInferenceError("Raw base model artifacts are forbidden in sidecar packages", "integrity");
        }
    }
}

export async function verifySidecarLicenseNotice(
    resourceRootInput: string,
    manifestResources: Record<string, string>,
): Promise<void> {
    const resourceRoot = await realpath(resourceRootInput);
    assertNoRawBaseArtifacts(Object.keys(manifestResources));

    let foundOpenMdw = false;
    for (const fileName of SIDECAR_LICENSE_FILES) {
        const expectedHash = Object.hasOwn(manifestResources, fileName) ? manifestResources[fileName] : undefined;
        if (typeof expectedHash !== "string" || !HEX_SHA256_RE.test(expectedHash)) {
            throw new LocalInferenceError(`Sidecar ${fileName} is absent from signed manifest`, "integrity");
        }
        const candidatePath = path.join(resourceRoot, fileName);
        let stat: Awaited<ReturnType<typeof lstat>>;
        try {
            stat = await lstat(candidatePath);
        } catch {
            throw new LocalInferenceError(`Sidecar ${fileName} is missing`, "integrity");
        }
        if (!stat.isFile() || stat.isSymbolicLink()) {
            throw new LocalInferenceError(`Sidecar ${fileName} must be a regular, non-symlink file`, "acl");
        }
        const resolved = await realpath(candidatePath);
        const rel = path.relative(resourceRoot, resolved);
        if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
            throw new LocalInferenceError(`Sidecar ${fileName} escaped packaged directory`, "acl");
        }
        const bytes = await readFile(resolved);
        const actualHash = createHash("sha256").update(bytes).digest("hex");
        if (actualHash !== expectedHash.toLowerCase()) {
            throw new LocalInferenceError(`Sidecar ${fileName} SHA-256 mismatch`, "integrity");
        }
        const text = bytes.toString("utf8");
        if (text.trim().length === 0) {
            throw new LocalInferenceError(`Sidecar ${fileName} must not be empty`, "integrity");
        }
        if (text.includes(OPENMDW_LICENSE_SPDX)) {
            foundOpenMdw = true;
        }
    }

    if (!foundOpenMdw) {
        throw new LocalInferenceError(
            `Sidecar LICENSE/NOTICE must declare ${OPENMDW_LICENSE_SPDX}`,
            "integrity",
        );
    }
}

export async function dispatchS2InferRequest(
    userDataPath: string,
    request: LocalInferenceRequest,
    config?: { features?: Record<string, unknown> },
): Promise<unknown> {
    if (!isMsaLocalSwitcherEnabled(config)) {
        const isPing = request.action === "request" && request.method === "bridge.ping";
        if (!isPing) {
            throw new LocalInferenceError("MSA local switcher is disabled by configuration", "acl");
        }
    }
    return getLocalInferenceSidecar(userDataPath).dispatch(request);
}
