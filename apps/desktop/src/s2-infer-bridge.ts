/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import path from "node:path";
import { classifySupervisorHost } from "@seventwos/workspace-module-msa-settings/supervisor-host";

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
import { ModelUpdater } from "./model-updater.js";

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
export const RAW_BASE_WEIGHT_EXTENSIONS = [".safetensors", ".gguf", ".bin", ".pt", ".pth", ".ckpt", ".onnx"] as const;

const HEX_SHA256_RE = /^[0-9a-f]{64}$/i;
const RAW_BASE_NAME_RE = /(?:^|[/\\_-])(raw[-_]?base|base[-_]?model)(?:$|[/\\._-])/i;

export const SUPERVISOR_API_KEY_SECRET = "msa.supervisor.apiKey";

export interface SupervisorSecretStore {
    getSecret(key: string): Promise<string | undefined>;
    setSecret(key: string, secret: string): Promise<void>;
    deleteSecret(key: string): Promise<void>;
}

const PRIVATE_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".home"] as const;
const OBFUSCATED_AUTHORITY_RE = /^(?:[^/?#@]*@)?((?:0x[0-9a-f]+|[0-9]+)(?:\.(?:0x[0-9a-f]+|[0-9]+))*\.?)(?::\d+)?$/i;

export function validateSupervisorEndpoint(value: unknown): string {
    if (
        typeof value !== "string" ||
        value.length > 2048 ||
        [...value].some((char) => char.charCodeAt(0) <= 0x1f || char.charCodeAt(0) === 0x7f)
    ) {
        throw new LocalInferenceError("Supervisor endpoint must be a bounded HTTPS URL", "acl");
    }
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new LocalInferenceError("Supervisor endpoint is not a valid URL", "acl");
    }
    const schemeSeparator = value.indexOf("//");
    if (schemeSeparator < 0) {
        throw new LocalInferenceError("Supervisor endpoint is not a valid HTTPS URL", "acl");
    }
    if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) {
        throw new LocalInferenceError("Supervisor endpoint must use HTTPS with no credentials or custom port", "acl");
    }
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    const rawHost = value
        .slice(schemeSeparator + 2)
        .split(/[/?#]/, 1)[0]
        .replace(/:\d+$/, "");
    if (OBFUSCATED_AUTHORITY_RE.test(rawHost) && isIP(rawHost.replace(/\.$/, "")) !== 4) {
        throw new LocalInferenceError("Supervisor endpoint must not use an obfuscated IP address", "acl");
    }
    if (
        host === "localhost" ||
        PRIVATE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix)) ||
        classifySupervisorHost(host) !== "public"
    ) {
        throw new LocalInferenceError("Supervisor endpoint must not target localhost or a private IP address", "acl");
    }
    return url.toString();
}

export type SupervisorDnsResolver = (
    hostname: string,
    options: { all: true; verbatim: true },
) => Promise<Array<{ address: string; family: number }>>;

export async function validateSupervisorEndpointResolved(
    value: unknown,
    resolver: SupervisorDnsResolver = lookup,
): Promise<{ endpoint: string; address?: string; family?: number }> {
    const endpoint = validateSupervisorEndpoint(value);
    const host = new URL(endpoint).hostname
        .toLowerCase()
        .replace(/^\[|\]$/g, "")
        .replace(/\.$/, "");
    if (isIP(host)) return { endpoint, address: host, family: isIP(host) };
    try {
        const addresses = await resolver(host, { all: true, verbatim: true });
        if (
            addresses.length === 0 ||
            addresses.some(({ address }) => isIP(address) === 0 || classifySupervisorHost(address) !== "public")
        ) {
            throw new LocalInferenceError("Supervisor endpoint resolves to a private or invalid address", "acl");
        }
        return { endpoint, address: addresses[0].address, family: addresses[0].family };
    } catch (error) {
        if (error instanceof LocalInferenceError) throw error;
        throw new LocalInferenceError("Unable to resolve supervisor endpoint safely", "acl");
    }
}

export function maskSupervisorApiKey(value: string | undefined): string {
    return value ? "••••••••" : "";
}

export async function setSupervisorApiKey(store: SupervisorSecretStore, value: unknown): Promise<void> {
    if (value === null || value === undefined) {
        await store.deleteSecret(SUPERVISOR_API_KEY_SECRET);
        return;
    }
    if (typeof value !== "string") {
        throw new LocalInferenceError("Supervisor API key is invalid", "acl");
    }
    const trimmed = value.trim();
    if (trimmed.length === 0) {
        await store.deleteSecret(SUPERVISOR_API_KEY_SECRET);
        return;
    }
    if (trimmed.length > 4096 || [...value].some((char) => char.charCodeAt(0) <= 0x1f || char.charCodeAt(0) === 0x7f)) {
        throw new LocalInferenceError("Supervisor API key is invalid", "acl");
    }
    await store.setSecret(SUPERVISOR_API_KEY_SECRET, trimmed);
}

export async function getMaskedSupervisorApiKey(store: SupervisorSecretStore): Promise<string> {
    try {
        return maskSupervisorApiKey(await store.getSecret(SUPERVISOR_API_KEY_SECRET));
    } catch {
        throw new LocalInferenceError("Unable to read the supervisor API key", "acl");
    }
}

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
        throw new LocalInferenceError(`Sidecar LICENSE/NOTICE must declare ${OPENMDW_LICENSE_SPDX}`, "integrity");
    }
}

export async function dispatchModelUpdate(
    userDataPath: string,
    manifest: unknown,
    config?: { features?: Record<string, unknown> },
): Promise<unknown> {
    if (!isMsaLocalSwitcherEnabled(config)) {
        throw new LocalInferenceError("MSA local switcher is disabled by configuration", "acl");
    }
    const updater = new ModelUpdater({
        root: path.join(resolveLocalInferenceCacheDir(userDataPath), "ota"),
        publicKey: PACKAGED_MODEL_PIN_PUBLIC_KEY,
        healthcheck: async (modelRoot) => {
            await stopLocalInferenceSidecar();
            const sidecar = getLocalInferenceSidecar(userDataPath, modelRoot);
            const response = (await sidecar.dispatch({ action: "request", method: "bridge.ping" })) as { ok?: boolean };
            return response?.ok === true;
        },
        afterRollback: async (modelRoot) => {
            await stopLocalInferenceSidecar();
            getLocalInferenceSidecar(userDataPath, modelRoot);
        },
    });
    return updater.apply(manifest);
}

export async function dispatchS2InferRequest(
    userDataPath: string,
    request: LocalInferenceRequest,
    config?: { features?: Record<string, unknown> },
    supervisorEndpoint?: unknown,
    resolver: SupervisorDnsResolver = lookup,
): Promise<unknown> {
    if (!isMsaLocalSwitcherEnabled(config)) {
        const isPing = request.action === "request" && request.method === "bridge.ping";
        if (!isPing) {
            throw new LocalInferenceError("MSA local switcher is disabled by configuration", "acl");
        }
    }
    if (supervisorEndpoint !== undefined && supervisorEndpoint !== null) {
        await validateSupervisorEndpointResolved(supervisorEndpoint, resolver);
        if (request.action !== "request") return getLocalInferenceSidecar(userDataPath).dispatch(request);
        // The signed sidecar currently has no consumer for a resolved-address pin. Forwarding
        // a hostname it can resolve again would reintroduce DNS-rebinding SSRF, so fail closed
        // until the sidecar implements and verifies this capability.
        throw new LocalInferenceError("Supervisor endpoint DNS pinning is unsupported by the sidecar", "acl");
    }
    return getLocalInferenceSidecar(userDataPath).dispatch(request);
}
