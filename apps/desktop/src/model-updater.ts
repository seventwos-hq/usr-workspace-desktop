/*
Copyright 2026 Seventwos
SPDX-License-Identifier: AGPL-3.0-only
*/

import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const SHA256 = /^[0-9a-f]{64}$/i;
const MAX_DOWNLOAD_BYTES = 8 * 1024 ** 3;
const ALLOWED_DOWNLOAD_HOSTS = new Set(["downloads.seventwos.com", "cdn.seventwos.com"]);
const USER_AGENT = "SeventwosDesktop/1.0";
const ED25519 = /^[0-9a-f]{128}$/i;
const PUBLIC_KEY = /^[0-9a-f]{64}$/i;
const FILE_NAME = /^(?![.]{1,2}$)(?![/\\])(?!.*(?:^|[/\\])[.]{1,2}(?:[/\\]|$))[A-Za-z0-9._/-]+$/;

export type ModelHardwareTier = "unsupported" | "base" | "enhanced";
export interface ModelDelta {
    path: string;
    url: string;
    size_bytes: number;
    sha256: string;
    baseSha256?: string;
}
export interface ModelManifest {
    format: "s2-model-delta-v1";
    model: string;
    version: string;
    minimumTier: Exclude<ModelHardwareTier, "unsupported">;
    deltas: ModelDelta[];
    signature: string;
}
export interface ModelUpdateOptions {
    root: string;
    publicKey: string;
    fetchImpl?: typeof fetch;
    healthcheck: (root: string) => Promise<boolean>;
    maxDownloadBytes?: number;
    afterRollback?: (root: string) => Promise<void>;
    totalmem?: () => number;
    cpus?: () => os.CpuInfo[];
}

export function detectModelHardwareTier(totalmem = os.totalmem(), cpuCount = os.cpus().length): ModelHardwareTier {
    if (totalmem < 8 * 1024 ** 3 || cpuCount < 4) return "unsupported";
    return totalmem >= 16 * 1024 ** 3 && cpuCount >= 8 ? "enhanced" : "base";
}

function fail(message: string): never {
    throw new Error(`model-update:${message}`);
}
function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return fail("malformed-manifest");
    return value as Record<string, unknown>;
}
function exactKeys(value: Record<string, unknown>, keys: readonly string[]): void {
    if (Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key)))
        fail("malformed-manifest");
}
function safePath(root: string, relative: string): string {
    if (!FILE_NAME.test(relative) || path.isAbsolute(relative)) fail("malformed-manifest");
    const resolved = path.resolve(root, relative);
    if (path.relative(root, resolved).startsWith("..") || resolved === root) fail("malformed-manifest");
    return resolved;
}
export function parseSignedModelManifest(input: unknown, publicKeyHex: string): ModelManifest {
    const value = record(input);
    exactKeys(value, ["format", "model", "version", "minimumTier", "deltas", "signature"]);
    const { format, model, version, minimumTier, deltas, signature } = value;
    if (
        format !== "s2-model-delta-v1" ||
        typeof model !== "string" ||
        !model ||
        model.length > 200 ||
        typeof version !== "string" ||
        !version ||
        version.length > 100 ||
        (minimumTier !== "base" && minimumTier !== "enhanced") ||
        !Array.isArray(deltas) ||
        deltas.length === 0 ||
        deltas.length > 256 ||
        typeof signature !== "string" ||
        !ED25519.test(signature)
    )
        return fail("malformed-manifest");
    const parsedDeltas = deltas.map((raw): ModelDelta => {
        const delta = record(raw);
        exactKeys(
            delta,
            Object.hasOwn(delta, "baseSha256")
                ? ["path", "url", "size_bytes", "sha256", "baseSha256"]
                : ["path", "url", "size_bytes", "sha256"],
        );
        const { path: relative, url, size_bytes, sha256, baseSha256 } = delta;
        if (
            typeof relative !== "string" ||
            !FILE_NAME.test(relative) ||
            typeof url !== "string" ||
            !url ||
            url.length > 2048 ||
            typeof size_bytes !== "number" ||
            !Number.isSafeInteger(size_bytes) ||
            size_bytes <= 0 ||
            size_bytes > MAX_DOWNLOAD_BYTES ||
            typeof sha256 !== "string" ||
            !SHA256.test(sha256) ||
            (baseSha256 !== undefined && (typeof baseSha256 !== "string" || !SHA256.test(baseSha256)))
        )
            return fail("malformed-manifest");
        return { path: relative, url, size_bytes, sha256, ...(baseSha256 === undefined ? {} : { baseSha256 }) };
    });
    if (new Set(parsedDeltas.map((delta) => delta.path)).size !== parsedDeltas.length) fail("malformed-manifest");
    if (!PUBLIC_KEY.test(publicKeyHex) || /^0+$/.test(publicKeyHex)) fail("signature-mismatch");
    const unsigned = { format, model, version, minimumTier, deltas: parsedDeltas };
    const key = createPublicKey({
        key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(publicKeyHex, "hex")]),
        format: "der",
        type: "spki",
    });
    if (!verify(null, Buffer.from(JSON.stringify(unsigned)), key, Buffer.from(signature, "hex")))
        fail("signature-mismatch");
    return { ...(unsigned as Omit<ModelManifest, "signature">), signature };
}

function approvedDownloadUrl(value: string): URL {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return fail("unsafe-url");
    }
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        (url.port && url.port !== "443") ||
        !ALLOWED_DOWNLOAD_HOSTS.has(host)
    ) {
        fail("unsafe-url");
    }
    return url;
}

async function assertContainedRegularPath(root: string, candidate: string): Promise<void> {
    const relative = path.relative(root, candidate);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) fail("unsafe-path");
    const resolvedRoot = await realpath(root);
    let current = candidate;
    while (current !== root) {
        const info = await lstat(current).catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return undefined;
            throw error;
        });
        if (info?.isSymbolicLink()) fail("unsafe-symlink");
        current = path.dirname(current);
    }
    const parent = path.dirname(candidate);
    const resolvedParent = await realpath(parent);
    const resolvedRelative = path.relative(resolvedRoot, resolvedParent);
    if (resolvedRelative.startsWith("..") || path.isAbsolute(resolvedRelative)) fail("unsafe-path");
}

async function copyCurrentWithoutSymlinks(source: string, destination: string): Promise<void> {
    const { readdir } = await import("node:fs/promises");
    const entries = await readdir(source, { withFileTypes: true });
    for (const entry of entries) {
        const from = path.join(source, entry.name);
        const to = path.join(destination, entry.name);
        const info = await lstat(from);
        if (info.isSymbolicLink()) fail("unsafe-symlink");
        if (info.isDirectory()) {
            await mkdir(to);
            await copyCurrentWithoutSymlinks(from, to);
        } else if (info.isFile()) {
            await copyRegularFile(from, to);
        } else {
            fail("unsafe-file-type");
        }
    }
}

async function copyRegularFile(source: string, destination: string): Promise<void> {
    const sourceHandle = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    let destinationHandle: Awaited<ReturnType<typeof open>> | undefined;
    try {
        const sourceInfo = await sourceHandle.stat();
        if (!sourceInfo.isFile()) fail("unsafe-file-type");
        destinationHandle = await open(
            destination,
            constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
            0o600,
        );
        const buffer = Buffer.allocUnsafe(64 * 1024);
        let position = 0;
        while (true) {
            const { bytesRead } = await sourceHandle.read(buffer, 0, buffer.length, position);
            if (!bytesRead) break;
            await destinationHandle.write(buffer, 0, bytesRead, position);
            position += bytesRead;
        }
    } finally {
        await destinationHandle?.close();
        await sourceHandle.close();
    }
}

async function streamDownload(
    response: Response,
    destination: string,
    expectedBytes: number,
    expectedHash: string,
    maxBytes = MAX_DOWNLOAD_BYTES,
): Promise<void> {
    if (!response.body) fail("download-failed");
    const temporary = `${destination}.download-${randomUUID()}`;
    const hash = createHash("sha256");
    let bytes = 0;
    const handle = await open(
        temporary,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
        0o600,
    );
    try {
        const reader = response.body.getReader();
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                bytes += value.byteLength;
                if (bytes > maxBytes) {
                    await reader.cancel();
                    fail("download-too-large");
                }
                hash.update(value);
                await handle.writeFile(value);
            }
        } finally {
            reader.releaseLock();
        }
        if (bytes !== expectedBytes || hash.digest("hex") !== expectedHash.toLowerCase())
            fail("download-size-or-hash-mismatch");
    } catch (error) {
        await handle.close().catch(() => undefined);
        await rm(temporary, { force: true });
        throw error;
    }
    await handle.close();
    await rm(destination, { force: true });
    await rename(temporary, destination);
}

function tierRank(tier: ModelHardwareTier): number {
    return { unsupported: 0, base: 1, enhanced: 2 }[tier];
}
async function fileHash(file: string): Promise<string> {
    return createHash("sha256")
        .update(await readFile(file))
        .digest("hex");
}
async function requireLicense(staged: string): Promise<void> {
    for (const required of ["LICENSE", "NOTICE"]) {
        const info = await lstat(safePath(staged, required)).catch(() => fail(`missing-${required.toLowerCase()}`));
        if (!info.isFile() || info.isSymbolicLink() || info.size === 0) fail(`missing-${required.toLowerCase()}`);
    }
}

export class ModelUpdater {
    private static readonly activeRoots = new Set<string>();

    public constructor(private readonly options: ModelUpdateOptions) {}

    public getHardwareTier(): ModelHardwareTier {
        return detectModelHardwareTier(
            (this.options.totalmem ?? os.totalmem)(),
            (this.options.cpus ?? os.cpus)().length,
        );
    }

    public async apply(manifestInput: unknown): Promise<{ tier: ModelHardwareTier; version: string }> {
        const manifest = parseSignedModelManifest(manifestInput, this.options.publicKey);
        const tier = this.getHardwareTier();
        if (tierRank(tier) < tierRank(manifest.minimumTier)) fail("under-spec-tier");
        for (const required of ["LICENSE", "NOTICE"]) {
            if (!manifest.deltas.some((delta) => delta.path === required)) fail(`missing-${required.toLowerCase()}`);
        }

        const root = path.resolve(this.options.root);
        if (ModelUpdater.activeRoots.has(root)) fail("update-in-progress");
        ModelUpdater.activeRoots.add(root);
        try {
            return await this.applyLocked(manifest, tier, root);
        } finally {
            ModelUpdater.activeRoots.delete(root);
        }
    }

    private async applyLocked(
        manifest: ModelManifest,
        tier: ModelHardwareTier,
        root: string,
    ): Promise<{ tier: ModelHardwareTier; version: string }> {
        const staging = path.join(root, `.staging-${randomUUID()}`);
        const current = path.join(root, "current");
        const backup = path.join(root, `.backup-${randomUUID()}`);
        let swapped = false;
        let hadCurrent = false;
        await mkdir(root, { recursive: true });
        try {
            await mkdir(staging, { recursive: true });
            try {
                await copyCurrentWithoutSymlinks(current, staging);
                hadCurrent = true;
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            }
            for (const delta of manifest.deltas) {
                const destination = safePath(staging, delta.path);
                await mkdir(path.dirname(destination), { recursive: true });
                if (delta.baseSha256) {
                    let oldHash: string;
                    try {
                        oldHash = await fileHash(destination);
                    } catch {
                        return fail("hash-mismatch");
                    }
                    if (oldHash.toLowerCase() !== delta.baseSha256.toLowerCase()) return fail("hash-mismatch");
                }
                await assertContainedRegularPath(staging, destination);
                const response = await (this.options.fetchImpl ?? fetch)(approvedDownloadUrl(delta.url), {
                    redirect: "error",
                    headers: { "User-Agent": USER_AGENT },
                });
                if (!response.ok) fail("download-failed");
                await streamDownload(
                    response,
                    destination,
                    delta.size_bytes,
                    delta.sha256,
                    this.options.maxDownloadBytes ?? MAX_DOWNLOAD_BYTES,
                );
            }
            await requireLicense(staging);
            if (hadCurrent) await rename(current, backup);
            await rename(staging, current);
            swapped = true;
            if (!(await this.options.healthcheck(current))) fail("healthcheck-failed");
            await rm(backup, { recursive: true, force: true });
            return { tier, version: manifest.version };
        } catch (error) {
            if (swapped) {
                await rm(current, { recursive: true, force: true });
                if (hadCurrent) await rename(backup, current);
                await this.options.afterRollback?.(current);
            } else if (
                hadCurrent &&
                !(await stat(current).then(
                    () => true,
                    () => false,
                ))
            ) {
                await rename(backup, current);
            }
            throw error;
        } finally {
            await rm(staging, { recursive: true, force: true });
        }
    }
}
