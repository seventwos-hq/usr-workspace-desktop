/*
Copyright 2026 Seventwos
SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { spawn, execFile, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
const MAX_TIMED_OUT_IDS = 1024;
const TRANSPORT = "s2-stdio-u32be-v1";
const ALLOWED_METHODS = new Set(["bridge.ping", "models.list", "cache.status", "cache.verify", "cache.install"]);
const HEX_PUBLIC_KEY_RE = /^[0-9a-f]{64}$/i;
const ALL_ZERO_KEY_RE = /^0{64}$/;
const HEX_SHA256_RE = /^[0-9a-f]{64}$/i;
const HEX_SIGNATURE_RE = /^[0-9a-f]{128}$/i;
const FULL_COMMIT_SHA_RE = /^[0-9a-f]{40}$/;
const execFileAsync = promisify(execFile);

// Compiled-in packaged trust anchors (64-hex raw Ed25519 public keys).
// Fail closed when unconfigured until release signing keys are compiled into the packaged main bundle.
export const PACKAGED_RESOURCE_PUBLIC_KEY = "";
export const PACKAGED_MODEL_PIN_PUBLIC_KEY = "";
export const PINNED_SIDECAR_COMMIT = "ddb16abece721bcde89620e486bb102dd68ed60a";

export interface LocalInferenceConfig {
    executablePath: string;
    modelsLockPath: string;
    resourceManifestPath: string;
    resourceRoot?: string;
    cacheDir: string;
    cacheDirRoot?: string;
    resourcePublicKey: string;
    modelPinPublicKey: string;
    expectedSidecarCommit: string;
    requestTimeoutMs?: number;
}

export interface LocalInferenceStatus {
    state: "stopped" | "ready" | "crashed";
    pid?: number;
    transport: typeof TRANSPORT;
    listener: false;
    pendingRequests: number;
}

export type LocalInferenceRequest =
    | { action: "request"; method: string; params?: Record<string, unknown> }
    | { action: "status" }
    | { action: "cancel" };

interface ResourceManifest {
    format: "s2-desktop-resources-v1";
    sidecarCommit: string;
    modelPinPublicKey: string;
    resources: Record<string, string>;
    signature: string;
}

interface PendingRequest {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
}

type SpawnSidecar = typeof spawn;

export class LocalInferenceError extends Error {
    public constructor(
        message: string,
        public readonly code:
            | "invalid-request"
            | "integrity"
            | "acl"
            | "crashed"
            | "cancelled"
            | "timeout"
            | "protocol",
    ) {
        super(message);
        this.name = "LocalInferenceError";
    }
}

const SANITIZED_ERROR_MESSAGES: Record<LocalInferenceError["code"], string> = {
    "invalid-request": "local-inference:invalid-request",
    "integrity": "local-inference:integrity",
    "acl": "local-inference:acl",
    "crashed": "local-inference:crashed",
    "cancelled": "local-inference:cancelled",
    "timeout": "local-inference:timeout",
    "protocol": "local-inference:protocol",
};

export function sanitizeLocalInferenceError(error: unknown): Error {
    if (error instanceof LocalInferenceError) {
        return new Error(SANITIZED_ERROR_MESSAGES[error.code]);
    }
    return new Error("local-inference:internal");
}

function isConfiguredPublicKey(hex: string): boolean {
    return HEX_PUBLIC_KEY_RE.test(hex) && !ALL_ZERO_KEY_RE.test(hex);
}

function isPathContainedIn(rootDir: string, targetPath: string): boolean {
    const rel = path.relative(rootDir, targetPath);
    return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function toManifestResourceKey(resourceRoot: string, resolvedFilePath: string): string {
    const rel = path.relative(resourceRoot, resolvedFilePath);
    if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
        throw new LocalInferenceError("Sidecar resources escaped their packaged directory", "acl");
    }
    const normalized = rel.split(path.sep).join("/");
    if (normalized.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
        throw new LocalInferenceError("Invalid sidecar resource relative path", "acl");
    }
    return normalized;
}

export function resolveLocalInferenceCacheDir(userDataPath: string): string {
    if (!userDataPath || userDataPath.includes("\0") || !path.isAbsolute(userDataPath)) {
        throw new LocalInferenceError("Sidecar cache directory root must be an absolute path", "acl");
    }
    const normalizedRoot = path.resolve(userDataPath);
    const cacheDir = path.resolve(normalizedRoot, "local-inference", "cache", "models");
    if (!isPathContainedIn(normalizedRoot, cacheDir)) {
        throw new LocalInferenceError("Sidecar cache directory escaped user data directory", "acl");
    }
    return cacheDir;
}

async function verifyCacheDirContainment(cacheDir: string, cacheDirRoot?: string): Promise<void> {
    if (!cacheDir || cacheDir.includes("\0") || !path.isAbsolute(cacheDir)) {
        throw new LocalInferenceError("Sidecar cache directory must be an absolute path", "acl");
    }
    if (cacheDirRoot === undefined) return;
    if (!cacheDirRoot || cacheDirRoot.includes("\0") || !path.isAbsolute(cacheDirRoot)) {
        throw new LocalInferenceError("Sidecar cache directory root must be an absolute path", "acl");
    }
    const normalizedRoot = path.resolve(cacheDirRoot);
    const normalizedCache = path.resolve(cacheDir);
    if (!isPathContainedIn(normalizedRoot, normalizedCache)) {
        throw new LocalInferenceError("Sidecar cache directory escaped its allowed root", "acl");
    }
    let realRoot: string;
    try {
        const rootStat = await lstat(normalizedRoot);
        if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
            throw new LocalInferenceError("Sidecar cache root must be a non-symlink directory", "acl");
        }
        realRoot = await realpath(normalizedRoot);
    } catch (err) {
        if (err instanceof LocalInferenceError) throw err;
        throw new LocalInferenceError("Sidecar cache root is unavailable", "acl");
    }
    let probe = normalizedCache;
    while (true) {
        try {
            const stat = await lstat(probe);
            if (stat.isSymbolicLink()) {
                throw new LocalInferenceError("Sidecar cache directory must not contain symlinks", "acl");
            }
            const realProbe = await realpath(probe);
            if (realProbe !== realRoot && !isPathContainedIn(realRoot, realProbe)) {
                throw new LocalInferenceError("Sidecar cache directory escaped its allowed root", "acl");
            }
            break;
        } catch (err) {
            if (err instanceof LocalInferenceError) throw err;
            const code = (err as NodeJS.ErrnoException | undefined)?.code;
            if (code !== "ENOENT" && code !== "ENOTDIR") {
                throw new LocalInferenceError("Cannot verify sidecar cache directory", "acl");
            }
            const parent = path.dirname(probe);
            if (parent === probe) break;
            probe = parent;
        }
    }
}

function ed25519PublicKey(hex: string): KeyObject {
    if (!isConfiguredPublicKey(hex)) throw new LocalInferenceError("Invalid Ed25519 public key", "integrity");
    return createPublicKey({
        key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(hex, "hex")]),
        format: "der",
        type: "spki",
    });
}

async function checkedFile(filePath: string, resourceRoot: string, platform: NodeJS.Platform): Promise<string> {
    let stat;
    try {
        stat = await lstat(filePath);
    } catch {
        throw new LocalInferenceError("Sidecar resource is missing", "integrity");
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new LocalInferenceError("Sidecar resource must be a regular, non-symlink file", "acl");
    }
    const resolvedPath = await realpath(filePath);
    if (!isPathContainedIn(resourceRoot, resolvedPath)) {
        throw new LocalInferenceError("Sidecar resources escaped their packaged directory", "acl");
    }
    if (platform !== "win32" && (stat.mode & 0o022) !== 0) {
        throw new LocalInferenceError("Sidecar resource is writable by group or other users", "acl");
    }
    if (platform === "win32") {
        let acl: string;
        try {
            ({ stdout: acl } = await execFileAsync("icacls.exe", [resolvedPath], { windowsHide: true }));
        } catch {
            throw new LocalInferenceError("Cannot verify sidecar resource ACL", "acl");
        }
        for (const line of acl.split(/\r?\n/)) {
            if (!/(?:Everyone|Authenticated Users|BUILTIN\\Users|\*S-1-1-0|\*S-1-5-11|\*S-1-5-32-545):/i.test(line))
                continue;
            if (/\((?:(?:F|M|W|WO|WD|WDAC|DE|DC)[,;)]|[^)]*[,;](?:F|M|W|WO|WD|WDAC|DE|DC)(?=[,;)]))/i.test(line)) {
                throw new LocalInferenceError("Sidecar resource ACL allows unprivileged modification", "acl");
            }
        }
    }
    return resolvedPath;
}

export interface VerifiedLocalInferenceResources {
    executablePath: string;
    modelsLockPath: string;
}

export async function verifyLocalInferenceResources(
    config: LocalInferenceConfig,
    platform: NodeJS.Platform = process.platform,
): Promise<VerifiedLocalInferenceResources> {
    if (!FULL_COMMIT_SHA_RE.test(config.expectedSidecarCommit)) {
        throw new LocalInferenceError("Invalid expected sidecar commit SHA", "integrity");
    }
    if (!isConfiguredPublicKey(config.resourcePublicKey)) {
        throw new LocalInferenceError("Invalid resource public key", "integrity");
    }
    if (!isConfiguredPublicKey(config.modelPinPublicKey)) {
        throw new LocalInferenceError("Invalid model pin public key", "integrity");
    }
    const resourceRootInput = config.resourceRoot ?? path.dirname(config.resourceManifestPath);
    let resourceRoot: string;
    try {
        const rootStat = await lstat(resourceRootInput);
        if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
            throw new LocalInferenceError("Sidecar resource root must be a non-symlink directory", "acl");
        }
        resourceRoot = await realpath(resourceRootInput);
    } catch (err) {
        if (err instanceof LocalInferenceError) throw err;
        throw new LocalInferenceError("Sidecar resource root is missing", "integrity");
    }
    await verifyCacheDirContainment(config.cacheDir, config.cacheDirRoot);
    const [resolvedExecutablePath, resolvedModelsLockPath, resolvedManifestPath] = await Promise.all([
        checkedFile(config.executablePath, resourceRoot, platform),
        checkedFile(config.modelsLockPath, resourceRoot, platform),
        checkedFile(config.resourceManifestPath, resourceRoot, platform),
    ]);
    const manifestBytes = await readFile(resolvedManifestPath);
    if (manifestBytes.length > MAX_FRAME_BYTES)
        throw new LocalInferenceError("Resource manifest too large", "integrity");
    let parsedManifest: unknown;
    try {
        parsedManifest = JSON.parse(manifestBytes.toString("utf8"));
    } catch {
        throw new LocalInferenceError("Invalid resource manifest", "integrity");
    }
    if (!parsedManifest || typeof parsedManifest !== "object" || Array.isArray(parsedManifest)) {
        throw new LocalInferenceError("Invalid resource manifest", "integrity");
    }
    const manifest = parsedManifest as ResourceManifest;
    const { signature, ...signedPayload } = manifest;
    if (
        manifest.format !== "s2-desktop-resources-v1" ||
        typeof signature !== "string" ||
        !HEX_SIGNATURE_RE.test(signature) ||
        typeof manifest.sidecarCommit !== "string" ||
        !FULL_COMMIT_SHA_RE.test(manifest.sidecarCommit) ||
        typeof manifest.modelPinPublicKey !== "string" ||
        !manifest.resources ||
        typeof manifest.resources !== "object" ||
        Array.isArray(manifest.resources)
    ) {
        throw new LocalInferenceError("Invalid resource manifest fields", "integrity");
    }
    const valid = verify(
        null,
        Buffer.from(JSON.stringify(signedPayload)),
        ed25519PublicKey(config.resourcePublicKey),
        Buffer.from(signature, "hex"),
    );
    if (!valid) throw new LocalInferenceError("Invalid sidecar resource signature", "integrity");
    if (manifest.modelPinPublicKey.toLowerCase() !== config.modelPinPublicKey.toLowerCase()) {
        throw new LocalInferenceError("Model pin public key mismatch", "integrity");
    }
    if (manifest.sidecarCommit !== config.expectedSidecarCommit) {
        throw new LocalInferenceError("Sidecar commit mismatch", "integrity");
    }
    for (const resolvedPath of [resolvedExecutablePath, resolvedModelsLockPath]) {
        const resourceKey = toManifestResourceKey(resourceRoot, resolvedPath);
        const expectedHash = Object.hasOwn(manifest.resources, resourceKey)
            ? manifest.resources[resourceKey]
            : undefined;
        if (typeof expectedHash !== "string" || !HEX_SHA256_RE.test(expectedHash)) {
            throw new LocalInferenceError("Sidecar resource is absent from signed manifest", "integrity");
        }
        const actualHash = createHash("sha256")
            .update(await readFile(resolvedPath))
            .digest("hex");
        if (actualHash !== expectedHash.toLowerCase())
            throw new LocalInferenceError("Sidecar resource hash mismatch", "integrity");
    }
    return {
        executablePath: resolvedExecutablePath,
        modelsLockPath: resolvedModelsLockPath,
    };
}

export class LocalInferenceSidecar {
    private child?: ChildProcessWithoutNullStreams;
    private starting?: Promise<void>;
    private nextId = 1;
    private inputChunks: Buffer[] = [];
    private inputBytes = 0;
    private expectedFrameLength: number | null = null;
    private state: LocalInferenceStatus["state"] = "stopped";
    private readonly pending = new Map<string, PendingRequest>();
    private readonly timedOutIds = new Set<string>();

    public constructor(
        private readonly config: LocalInferenceConfig,
        private readonly spawnSidecar: SpawnSidecar = spawn,
        private readonly platform: NodeJS.Platform = process.platform,
    ) {}

    public status(): LocalInferenceStatus {
        return {
            state: this.state,
            pid: this.child?.pid,
            transport: TRANSPORT,
            listener: false,
            pendingRequests: this.pending.size,
        };
    }

    public async dispatch(request: LocalInferenceRequest): Promise<unknown> {
        if (!request || typeof request !== "object")
            throw new LocalInferenceError("Invalid request", "invalid-request");
        if (request.action === "status") return this.status();
        if (request.action === "cancel") {
            await this.stop();
            return { cancelled: true };
        }
        if (request.action !== "request" || !ALLOWED_METHODS.has(request.method)) {
            throw new LocalInferenceError("Sidecar method is not allowed", "invalid-request");
        }
        if (
            request.params !== undefined &&
            (!request.params || Array.isArray(request.params) || typeof request.params !== "object")
        ) {
            throw new LocalInferenceError("Sidecar params must be an object", "invalid-request");
        }
        await this.start();
        const child = this.child;
        if (!child) throw new LocalInferenceError("Sidecar is unavailable", "crashed");
        const id = String(this.nextId++);
        const payload = Buffer.from(
            JSON.stringify({ jsonrpc: "2.0", id, method: request.method, params: request.params ?? {} }),
        );
        if (payload.length > MAX_FRAME_BYTES)
            throw new LocalInferenceError("Request frame too large", "invalid-request");
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                if (!this.pending.delete(id)) return;
                this.recordTimedOutId(id);
                reject(new LocalInferenceError("Sidecar request timed out", "timeout"));
            }, this.config.requestTimeoutMs ?? 30_000);
            timer.unref();
            this.pending.set(id, { resolve, reject, timer });
            const header = Buffer.alloc(4);
            header.writeUInt32BE(payload.length);
            child.stdin.write(Buffer.concat([header, payload]), (error) => {
                if (error) this.failRequest(id, new LocalInferenceError("Sidecar stdin failed", "crashed"));
            });
        });
    }

    public async stop(): Promise<void> {
        const child = this.child;
        this.child = undefined;
        this.starting = undefined;
        this.state = "stopped";
        this.resetInputBuffer();
        this.timedOutIds.clear();
        this.rejectAll(new LocalInferenceError("Sidecar request cancelled", "cancelled"));
        if (!child || child.exitCode !== null || child.signalCode !== null) return;
        if (this.platform === "win32") child.stdin.end();
        child.kill();
        await new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
                child.kill("SIGKILL");
                resolve();
            }, 2_000);
            timer.unref();
            child.once("exit", () => {
                clearTimeout(timer);
                resolve();
            });
        });
    }

    private async start(): Promise<void> {
        if (this.child) return;
        this.starting ??= this.launch().finally(() => {
            this.starting = undefined;
        });
        return this.starting;
    }

    private async launch(): Promise<void> {
        this.state = "stopped";
        const verified = await verifyLocalInferenceResources(this.config, this.platform);
        const child = this.spawnSidecar(
            verified.executablePath,
            [
                "serve",
                "--models-lock",
                verified.modelsLockPath,
                "--cache-dir",
                this.config.cacheDir,
                "--pin-public-key",
                this.config.modelPinPublicKey,
            ],
            { shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
        );
        this.child = child;
        this.state = "ready";
        this.resetInputBuffer();
        this.timedOutIds.clear();
        child.stdout.on("data", (chunk: Buffer) => this.consume(chunk));
        child.once("error", () => this.crashed());
        child.once("exit", () => {
            if (this.child === child) {
                this.child = undefined;
                this.state = "crashed";
                this.resetInputBuffer();
                this.timedOutIds.clear();
                this.rejectAll(new LocalInferenceError("Sidecar exited unexpectedly", "crashed"));
            }
        });
        // Drain and discard bytes past the cap instead of pausing so the child never deadlocks on a full stderr pipe.
        let stderrBytes = 0;
        child.stderr.on("data", (chunk: Buffer) => {
            if (stderrBytes >= MAX_STDERR_BYTES) return;
            stderrBytes += chunk.length;
        });
    }

    private consume(chunk: Buffer): void {
        if (!this.child || chunk.length === 0) return;
        let offset = 0;
        while (this.child && offset < chunk.length) {
            if (this.expectedFrameLength === null) {
                const needHeader = 4 - this.inputBytes;
                const takeHeader = Math.min(needHeader, chunk.length - offset);
                this.inputChunks.push(chunk.subarray(offset, offset + takeHeader));
                this.inputBytes += takeHeader;
                offset += takeHeader;
                if (this.inputBytes < 4) return;
                const length = this.peekFrameLength();
                if (length === 0 || length > MAX_FRAME_BYTES) {
                    this.resetInputBuffer();
                    this.crashed(new LocalInferenceError("Invalid sidecar frame length", "protocol"));
                    return;
                }
                this.expectedFrameLength = length;
            }
            const frameTotalBytes = this.expectedFrameLength + 4;
            const needPayload = frameTotalBytes - this.inputBytes;
            const takePayload = Math.min(needPayload, chunk.length - offset);
            if (takePayload > 0) {
                this.inputChunks.push(chunk.subarray(offset, offset + takePayload));
                this.inputBytes += takePayload;
                offset += takePayload;
            }
            if (this.inputBytes < frameTotalBytes) return;
            const bytes = this.takeFramePayload(this.expectedFrameLength);
            this.expectedFrameLength = null;
            let parsed: unknown;
            try {
                parsed = JSON.parse(bytes.toString("utf8"));
            } catch {
                this.crashed(new LocalInferenceError("Invalid sidecar JSON response", "protocol"));
                return;
            }
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                this.crashed(new LocalInferenceError("Unexpected sidecar response", "protocol"));
                return;
            }
            const response = parsed as {
                jsonrpc?: unknown;
                id?: unknown;
                result?: unknown;
                error?: { code?: unknown; message?: unknown; data?: unknown };
            };
            if (response.jsonrpc !== "2.0" || typeof response.id !== "string") {
                this.crashed(new LocalInferenceError("Unexpected sidecar response", "protocol"));
                return;
            }
            if (this.timedOutIds.delete(response.id)) {
                continue;
            }
            const pending = this.pending.get(response.id);
            if (!pending) {
                this.crashed(new LocalInferenceError("Unexpected sidecar response", "protocol"));
                return;
            }
            clearTimeout(pending.timer);
            this.pending.delete(response.id);
            if (response.error !== undefined) {
                if (
                    !response.error ||
                    typeof response.error !== "object" ||
                    typeof response.error.message !== "string"
                ) {
                    pending.reject(new LocalInferenceError("Invalid sidecar RPC error", "protocol"));
                } else {
                    const error = new LocalInferenceError(response.error.message, "protocol");
                    Object.assign(error, { rpcCode: response.error.code, rpcData: response.error.data });
                    pending.reject(error);
                }
            } else {
                pending.resolve(response.result);
            }
        }
    }

    private peekFrameLength(): number {
        const first = this.inputChunks[0];
        if (first.length >= 4) {
            return first.readUInt32BE(0);
        }
        const header = Buffer.allocUnsafe(4);
        let copied = 0;
        for (const chunk of this.inputChunks) {
            const take = Math.min(4 - copied, chunk.length);
            chunk.copy(header, copied, 0, take);
            copied += take;
            if (copied === 4) break;
        }
        return header.readUInt32BE(0);
    }

    private takeFramePayload(payloadLength: number): Buffer {
        const payload = Buffer.allocUnsafe(payloadLength);
        let skip = 4;
        let written = 0;
        for (const chunk of this.inputChunks) {
            if (written >= payloadLength) break;
            if (skip >= chunk.length) {
                skip -= chunk.length;
                continue;
            }
            const take = Math.min(chunk.length - skip, payloadLength - written);
            chunk.copy(payload, written, skip, skip + take);
            written += take;
            skip = 0;
        }
        this.resetInputBuffer();
        return payload;
    }

    private resetInputBuffer(): void {
        this.inputChunks = [];
        this.inputBytes = 0;
        this.expectedFrameLength = null;
    }

    private recordTimedOutId(id: string): void {
        if (this.timedOutIds.size >= MAX_TIMED_OUT_IDS) {
            const oldest = this.timedOutIds.values().next().value;
            if (oldest !== undefined) this.timedOutIds.delete(oldest);
        }
        this.timedOutIds.add(id);
    }

    private crashed(error = new LocalInferenceError("Sidecar process failed", "crashed")): void {
        const child = this.child;
        this.child = undefined;
        this.state = "crashed";
        this.resetInputBuffer();
        this.timedOutIds.clear();
        this.rejectAll(error);
        child?.kill();
    }

    private failRequest(id: string, error: Error): void {
        const pending = this.pending.get(id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pending.delete(id);
        pending.reject(error);
    }

    private rejectAll(error: Error): void {
        for (const id of this.pending.keys()) this.failRequest(id, error);
    }
}

let singleton: LocalInferenceSidecar | undefined;
let singletonCacheDir: string | undefined;
let singletonCacheDirRoot: string | undefined;
export function getLocalInferenceSidecar(userDataPath: string, cacheDirOverride?: string): LocalInferenceSidecar {
    const cacheDirRoot = path.resolve(userDataPath);
    if (!userDataPath || userDataPath.includes("\0") || !path.isAbsolute(userDataPath)) {
        throw new LocalInferenceError("Sidecar cache directory root must be an absolute path", "acl");
    }
    let cacheDir: string;
    if (cacheDirOverride === undefined) {
        cacheDir = resolveLocalInferenceCacheDir(userDataPath);
    } else {
        if (!cacheDirOverride || cacheDirOverride.includes("\0") || !path.isAbsolute(cacheDirOverride)) {
            throw new LocalInferenceError("Sidecar cache directory override must be an absolute path", "acl");
        }
        cacheDir = path.resolve(cacheDirOverride);
        if (!isPathContainedIn(cacheDirRoot, cacheDir)) {
            throw new LocalInferenceError("Sidecar cache directory override escaped user data directory", "acl");
        }
    }
    if (!isConfiguredPublicKey(PACKAGED_RESOURCE_PUBLIC_KEY) || !isConfiguredPublicKey(PACKAGED_MODEL_PIN_PUBLIC_KEY)) {
        throw new LocalInferenceError("Packaged sidecar trust configuration is unavailable", "integrity");
    }
    if (singleton) {
        if (singletonCacheDir !== cacheDir || singletonCacheDirRoot !== cacheDirRoot) {
            throw new LocalInferenceError("Sidecar cache directory mismatch", "acl");
        }
        return singleton;
    }
    const root = path.resolve(process.resourcesPath, "local-inference");
    singletonCacheDir = cacheDir;
    singletonCacheDirRoot = cacheDirRoot;
    singleton = new LocalInferenceSidecar({
        executablePath: path.join(root, process.platform === "win32" ? "s2-infer-bridge.exe" : "s2-infer-bridge"),
        modelsLockPath: path.join(root, "models.lock"),
        resourceManifestPath: path.join(root, "resources.json"),
        resourceRoot: root,
        cacheDir,
        cacheDirRoot,
        resourcePublicKey: PACKAGED_RESOURCE_PUBLIC_KEY,
        modelPinPublicKey: PACKAGED_MODEL_PIN_PUBLIC_KEY,
        expectedSidecarCommit: PINNED_SIDECAR_COMMIT,
    });
    return singleton;
}

export async function stopLocalInferenceSidecar(): Promise<void> {
    await singleton?.stop();
    singleton = undefined;
    singletonCacheDir = undefined;
    singletonCacheDirRoot = undefined;
}
