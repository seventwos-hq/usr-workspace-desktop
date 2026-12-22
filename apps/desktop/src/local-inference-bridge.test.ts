/*
Copyright 2026 Seventwos
SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { EventEmitter } from "node:events";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
} from "./local-inference-bridge.js";

const TEST_COMMIT_SHA = PINNED_SIDECAR_COMMIT;

function publicHex(key: KeyObject): string {
    return key.export({ format: "der", type: "spki" }).subarray(-32).toString("hex");
}

function encodeFrame(payload: unknown): Buffer {
    const bytes = Buffer.from(JSON.stringify(payload));
    const header = Buffer.alloc(4);
    header.writeUInt32BE(bytes.length);
    return Buffer.concat([header, bytes]);
}

function fakeChild() {
    const emitter = new EventEmitter();
    const child = Object.assign(emitter, {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        pid: 4242,
        exitCode: null as number | null,
        signalCode: null as NodeJS.Signals | null,
        kill: vi.fn((_signal?: NodeJS.Signals) => {
            child.exitCode = 0;
            queueMicrotask(() => child.emit("exit", 0, null));
            return true;
        }),
    });
    child.stdin.on("data", (frame: Buffer) => {
        const request = JSON.parse(frame.subarray(4).toString("utf8")) as { id: string; method: string };
        const result = { service: "s2-infer-bridge", transport: "s2-stdio-u32be-v1", method: request.method };
        const response = encodeFrame({ jsonrpc: "2.0", id: request.id, result });
        // Exercise fragmented reads as well as no-listener stdio framing.
        child.stdout.write(response.subarray(0, 9));
        child.stdout.write(response.subarray(9));
    });
    return child;
}

describe("LocalInferenceSidecar", () => {
    let root: string;
    let userDataRoot: string;
    let config: LocalInferenceConfig;
    let resourcePrivateKey: KeyObject;
    let resourcePublicKey: string;
    let modelPinPublicKey: string;
    let executable: string;
    let modelsLock: string;
    let manifestPath: string;

    async function writeManifest(overrides: Record<string, unknown> = {}): Promise<void> {
        const payload = {
            format: "s2-desktop-resources-v1",
            sidecarCommit: TEST_COMMIT_SHA,
            modelPinPublicKey,
            resources: {
                "s2-infer-bridge.exe": createHash("sha256")
                    .update(await readFile(executable))
                    .digest("hex"),
                "models.lock": createHash("sha256")
                    .update(await readFile(modelsLock))
                    .digest("hex"),
            },
            ...overrides,
        };
        const signature = sign(null, Buffer.from(JSON.stringify(payload)), resourcePrivateKey).toString("hex");
        await writeFile(manifestPath, JSON.stringify({ ...payload, signature }), { mode: 0o600 });
    }

    beforeEach(async () => {
        root = await mkdtemp(path.join(tmpdir(), "s2-desktop-sidecar-"));
        userDataRoot = await mkdtemp(path.join(tmpdir(), "s2-desktop-userdata-"));
        executable = path.join(root, "s2-infer-bridge.exe");
        modelsLock = path.join(root, "models.lock");
        manifestPath = path.join(root, "resources.json");
        const resource = generateKeyPairSync("ed25519");
        const model = generateKeyPairSync("ed25519");
        resourcePrivateKey = resource.privateKey;
        resourcePublicKey = publicHex(resource.publicKey);
        modelPinPublicKey = publicHex(model.publicKey);
        await writeFile(executable, "signed-sidecar-fixture", { mode: 0o700 });
        await writeFile(modelsLock, "signed-models-lock-fixture", { mode: 0o600 });
        config = {
            executablePath: executable,
            modelsLockPath: modelsLock,
            resourceManifestPath: manifestPath,
            resourceRoot: root,
            cacheDir: resolveLocalInferenceCacheDir(userDataRoot),
            cacheDirRoot: userDataRoot,
            resourcePublicKey,
            modelPinPublicKey,
            expectedSidecarCommit: TEST_COMMIT_SHA,
            requestTimeoutMs: 100,
        };
        await writeManifest();
    });

    afterEach(async () => {
        await stopLocalInferenceSidecar();
        await rm(root, { recursive: true, force: true });
        await rm(userDataRoot, { recursive: true, force: true });
    });

    it("rejects an invalid resource signature before spawning", async () => {
        const wrong = generateKeyPairSync("ed25519");
        resourcePrivateKey = wrong.privateKey;
        await writeManifest();
        const spawner = vi.fn();
        const bridge = new LocalInferenceSidecar(config, spawner as never);
        await expect(bridge.dispatch({ action: "request", method: "bridge.ping" })).rejects.toMatchObject({
            code: "integrity",
        });
        expect(spawner).not.toHaveBeenCalled();
    });

    it("rejects modified executable bytes and their packaged hash", async () => {
        await writeFile(executable, "tampered", { mode: 0o700 });
        await expect(verifyLocalInferenceResources(config)).rejects.toThrow("hash mismatch");
    });

    it("rejects a model pin that differs from the trusted pin", async () => {
        config.modelPinPublicKey = publicHex(generateKeyPairSync("ed25519").publicKey);
        await expect(verifyLocalInferenceResources(config)).rejects.toThrow("pin public key mismatch");
    });

    it("rejects writable packaged resources", async () => {
        await chmod(executable, 0o777);
        await expect(verifyLocalInferenceResources(config, "linux")).rejects.toMatchObject({ code: "acl" });
    });

    it("ignores process.env trust-anchor and cache-dir overrides and fails closed when compiled-in keys are unconfigured", () => {
        expect(PACKAGED_RESOURCE_PUBLIC_KEY).toBe("");
        expect(PACKAGED_MODEL_PIN_PUBLIC_KEY).toBe("");
        const prevResourceKey = process.env.SEVENTWOS_INFER_RESOURCE_PUBLIC_KEY;
        const prevModelPinKey = process.env.SEVENTWOS_INFER_MODEL_PIN_PUBLIC_KEY;
        const prevCacheDir = process.env.SEVENTWOS_INFER_CACHE_DIR;
        process.env.SEVENTWOS_INFER_RESOURCE_PUBLIC_KEY = resourcePublicKey;
        process.env.SEVENTWOS_INFER_MODEL_PIN_PUBLIC_KEY = modelPinPublicKey;
        process.env.SEVENTWOS_INFER_CACHE_DIR = path.join(tmpdir(), "attacker-cache");
        try {
            expect(() => getLocalInferenceSidecar("")).toThrow(LocalInferenceError);
            try {
                getLocalInferenceSidecar("");
            } catch (err) {
                expect(err).toMatchObject({ code: "acl" });
            }
            expect(() => getLocalInferenceSidecar("relative/user-data")).toThrow(LocalInferenceError);
            try {
                getLocalInferenceSidecar("relative/user-data");
            } catch (err) {
                expect(err).toMatchObject({ code: "acl" });
            }
            expect(() => getLocalInferenceSidecar(userDataRoot)).toThrow(LocalInferenceError);
            try {
                getLocalInferenceSidecar(userDataRoot);
            } catch (err) {
                expect(err).toMatchObject({ code: "integrity" });
            }
            const resolvedCache = resolveLocalInferenceCacheDir(userDataRoot);
            expect(resolvedCache).toBe(path.join(path.resolve(userDataRoot), "local-inference", "cache", "models"));
        } finally {
            if (prevResourceKey === undefined) delete process.env.SEVENTWOS_INFER_RESOURCE_PUBLIC_KEY;
            else process.env.SEVENTWOS_INFER_RESOURCE_PUBLIC_KEY = prevResourceKey;
            if (prevModelPinKey === undefined) delete process.env.SEVENTWOS_INFER_MODEL_PIN_PUBLIC_KEY;
            else process.env.SEVENTWOS_INFER_MODEL_PIN_PUBLIC_KEY = prevModelPinKey;
            if (prevCacheDir === undefined) delete process.env.SEVENTWOS_INFER_CACHE_DIR;
            else process.env.SEVENTWOS_INFER_CACHE_DIR = prevCacheDir;
        }
    });

    it("rejects sidecar cache overrides outside the user data directory", () => {
        expect(() => getLocalInferenceSidecar(userDataRoot, path.join(userDataRoot, "..", "escaped-cache"))).toThrow(
            LocalInferenceError,
        );
        try {
            getLocalInferenceSidecar(userDataRoot, path.join(userDataRoot, "..", "escaped-cache"));
        } catch (err) {
            expect(err).toMatchObject({ code: "acl" });
        }
    });

    it("rejects all-zero placeholder trust-anchor keys and cacheDir escaping cacheDirRoot", async () => {
        const zeroKey = "0".repeat(64);
        await expect(verifyLocalInferenceResources({ ...config, resourcePublicKey: zeroKey })).rejects.toMatchObject({
            code: "integrity",
        });
        await expect(verifyLocalInferenceResources({ ...config, modelPinPublicKey: zeroKey })).rejects.toMatchObject({
            code: "integrity",
        });
        await expect(
            verifyLocalInferenceResources({
                ...config,
                cacheDir: path.join(userDataRoot, "..", "escaped-cache"),
                cacheDirRoot: userDataRoot,
            }),
        ).rejects.toMatchObject({ code: "acl" });
    });

    it("enforces full 40-char lowercase hex commit SHA pinning", async () => {
        expect(PINNED_SIDECAR_COMMIT).toBe("ddb16abece721bcde89620e486bb102dd68ed60a");
        await expect(
            verifyLocalInferenceResources({ ...config, expectedSidecarCommit: "ddb16abece" }),
        ).rejects.toMatchObject({ code: "integrity" });
        await expect(
            verifyLocalInferenceResources({ ...config, expectedSidecarCommit: TEST_COMMIT_SHA.toUpperCase() }),
        ).rejects.toMatchObject({ code: "integrity" });
        await writeManifest({ sidecarCommit: "ddb16abece" });
        await expect(verifyLocalInferenceResources(config)).rejects.toMatchObject({ code: "integrity" });
    });

    it("keys manifest resources by relative path and blocks basename collisions and parent escapes", async () => {
        const nestedDir = path.join(root, "bin");
        await mkdir(nestedDir, { mode: 0o700 });
        const nestedExecutable = path.join(nestedDir, "s2-infer-bridge.exe");
        await writeFile(nestedExecutable, "nested-sidecar-fixture", { mode: 0o700 });
        // Manifest still only has root basename "s2-infer-bridge.exe" and must NOT match "bin/s2-infer-bridge.exe".
        await expect(
            verifyLocalInferenceResources({ ...config, executablePath: nestedExecutable }),
        ).rejects.toMatchObject({ code: "integrity" });

        // Signing the exact relative path "bin/s2-infer-bridge.exe" succeeds.
        await writeManifest({
            resources: {
                "bin/s2-infer-bridge.exe": createHash("sha256")
                    .update(await readFile(nestedExecutable))
                    .digest("hex"),
                "models.lock": createHash("sha256")
                    .update(await readFile(modelsLock))
                    .digest("hex"),
            },
        });
        await expect(verifyLocalInferenceResources({ ...config, executablePath: nestedExecutable })).resolves.toEqual({
            executablePath: await realpath(nestedExecutable),
            modelsLockPath: await realpath(modelsLock),
        });

        // Executable outside resourceRoot must be rejected even if its hash were in the manifest.
        const outsideDir = await mkdtemp(path.join(tmpdir(), "s2-desktop-outside-"));
        try {
            const outsideExecutable = path.join(outsideDir, "s2-infer-bridge.exe");
            await writeFile(outsideExecutable, "signed-sidecar-fixture", { mode: 0o700 });
            await expect(
                verifyLocalInferenceResources({ ...config, executablePath: outsideExecutable }),
            ).rejects.toMatchObject({ code: "acl" });
        } finally {
            await rm(outsideDir, { recursive: true, force: true });
        }
    });

    it("spawns without a shell, uses stdio framing, and exposes no listener", async () => {
        const children: ReturnType<typeof fakeChild>[] = [];
        const spawner = vi.fn(() => {
            const child = fakeChild();
            children.push(child);
            return child;
        });
        const bridge = new LocalInferenceSidecar(config, spawner as never);
        expect(await bridge.dispatch({ action: "status" })).toMatchObject({ state: "stopped", listener: false });
        expect(spawner).not.toHaveBeenCalled();
        await expect(bridge.dispatch({ action: "request", method: "bridge.ping" })).resolves.toMatchObject({
            transport: "s2-stdio-u32be-v1",
        });
        expect(spawner).toHaveBeenCalledExactlyOnceWith(
            await realpath(executable),
            [
                "serve",
                "--models-lock",
                await realpath(modelsLock),
                "--cache-dir",
                config.cacheDir,
                "--pin-public-key",
                modelPinPublicKey,
            ],
            { shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
        );
        expect(children[0].stdin.read()).toBeNull();
        expect(bridge.status()).toMatchObject({ state: "ready", listener: false, pendingRequests: 0, pid: 4242 });
        await bridge.stop();
    });

    it("blocks inference orchestration and other methods outside the thin-launcher allowlist", async () => {
        const spawner = vi.fn();
        const bridge = new LocalInferenceSidecar(config, spawner as never);
        await expect(bridge.dispatch({ action: "request", method: "inference.run" })).rejects.toMatchObject({
            code: "invalid-request",
        });
        expect(spawner).not.toHaveBeenCalled();
    });

    it("rejects pending work on a crash and starts a fresh process on the next request", async () => {
        const children: ReturnType<typeof fakeChild>[] = [];
        const bridge = new LocalInferenceSidecar(config, (() => {
            const child = fakeChild();
            children.push(child);
            return child;
        }) as never);
        const first = bridge.dispatch({ action: "request", method: "bridge.ping" });
        await expect(first).resolves.toBeDefined();
        children[0].stdin.removeAllListeners("data");
        const waiting = bridge.dispatch({ action: "request", method: "models.list" });
        children[0].exitCode = 1;
        children[0].emit("exit", 1, null);
        await expect(waiting).rejects.toMatchObject({ code: "crashed" });
        expect(bridge.status().state).toBe("crashed");
        await expect(bridge.dispatch({ action: "request", method: "bridge.ping" })).resolves.toBeDefined();
        expect(children).toHaveLength(2);
        await bridge.stop();
    });

    it("cancels pending work, tears down the child, and resets status", async () => {
        let child: ReturnType<typeof fakeChild>;
        const bridge = new LocalInferenceSidecar(config, (() => {
            child = fakeChild();
            child.stdin.removeAllListeners("data");
            return child;
        }) as never);
        const request = bridge.dispatch({ action: "request", method: "cache.verify", params: { model_id: "fixture" } });
        await vi.waitFor(() => expect(bridge.status().pendingRequests).toBe(1));
        await expect(bridge.dispatch({ action: "cancel" })).resolves.toEqual({ cancelled: true });
        await expect(request).rejects.toMatchObject({ code: "cancelled" });
        expect(child!.kill).toHaveBeenCalled();
        expect(bridge.status()).toMatchObject({ state: "stopped", listener: false, pendingRequests: 0 });
    });

    it("fails closed on malformed, oversized header, or pre-header overflowing chunks without unbounded buffering", async () => {
        let child: ReturnType<typeof fakeChild>;
        const bridge = new LocalInferenceSidecar(config, (() => {
            child = fakeChild();
            child.stdin.removeAllListeners("data");
            return child;
        }) as never);
        const request = bridge.dispatch({ action: "request", method: "bridge.ping" });
        await vi.waitFor(() => expect(bridge.status().pendingRequests).toBe(1));
        const header = Buffer.alloc(4);
        header.writeUInt32BE(1024 * 1024 + 1);
        child!.stdout.write(header);
        await expect(request).rejects.toMatchObject({ code: "protocol" });
        expect(bridge.status().state).toBe("crashed");

        // Fresh launch: send a single chunk larger than MAX_FRAME_BYTES + 4 even with a valid small header.
        const secondRequest = bridge.dispatch({ action: "request", method: "bridge.ping" });
        await vi.waitFor(() => expect(bridge.status().pendingRequests).toBe(1));
        const overflowing = Buffer.alloc(1024 * 1024 + 5, 0x41);
        overflowing.writeUInt32BE(16, 0);
        child!.stdout.write(overflowing);
        await expect(secondRequest).rejects.toMatchObject({ code: "protocol" });
        expect(bridge.status().state).toBe("crashed");
    });

    it("reassembles 1-byte dribbled frames cleanly", async () => {
        let child: ReturnType<typeof fakeChild>;
        const bridge = new LocalInferenceSidecar(config, (() => {
            child = fakeChild();
            child.stdin.removeAllListeners("data");
            child.stdin.on("data", (frame: Buffer) => {
                const req = JSON.parse(frame.subarray(4).toString("utf8")) as { id: string };
                const full = encodeFrame({ jsonrpc: "2.0", id: req.id, result: { ok: true } });
                for (let i = 0; i < full.length; i++) {
                    child.stdout.write(full.subarray(i, i + 1));
                }
            });
            return child;
        }) as never);
        await expect(bridge.dispatch({ action: "request", method: "bridge.ping" })).resolves.toEqual({ ok: true });
        await bridge.stop();
    });

    it("ignores late responses for timed-out requests without crashing the shared sidecar", async () => {
        let child: ReturnType<typeof fakeChild>;
        const seenIds: string[] = [];
        const bridge = new LocalInferenceSidecar({ ...config, requestTimeoutMs: 40 }, (() => {
            child = fakeChild();
            child.stdin.removeAllListeners("data");
            child.stdin.on("data", (frame: Buffer) => {
                const req = JSON.parse(frame.subarray(4).toString("utf8")) as { id: string; method: string };
                seenIds.push(req.id);
                if (req.method === "models.list") {
                    child.stdout.write(encodeFrame({ jsonrpc: "2.0", id: req.id, result: { models: [] } }));
                }
            });
            return child;
        }) as never);
        const slow = bridge.dispatch({ action: "request", method: "cache.install" });
        await expect(slow).rejects.toMatchObject({ code: "timeout" });
        expect(bridge.status().state).toBe("ready");

        // Late response arrives for the timed-out request and must be ignored cleanly.
        child!.stdout.write(encodeFrame({ jsonrpc: "2.0", id: seenIds[0], result: { late: true } }));
        expect(bridge.status().state).toBe("ready");

        // Subsequent request succeeds on the same live sidecar without restart.
        await expect(bridge.dispatch({ action: "request", method: "models.list" })).resolves.toEqual({ models: [] });
        expect(bridge.status().state).toBe("ready");
        await bridge.stop();
    });

    it("drains stderr past 64 KiB without pausing the child pipe", async () => {
        let child: ReturnType<typeof fakeChild>;
        const bridge = new LocalInferenceSidecar(config, (() => {
            child = fakeChild();
            return child;
        }) as never);
        await expect(bridge.dispatch({ action: "request", method: "bridge.ping" })).resolves.toBeDefined();
        child!.stderr.write(Buffer.alloc(70 * 1024, 0x78));
        expect(child!.stderr.isPaused()).toBe(false);
        await expect(bridge.dispatch({ action: "request", method: "models.list" })).resolves.toBeDefined();
        await bridge.stop();
    });

    it("sanitizes LocalInferenceError and unexpected errors without leaking host paths or ACL details", () => {
        const aclErr = sanitizeLocalInferenceError(
            new LocalInferenceError("ACL failed on C:\\Users\\secret\\models.lock (BUILTIN\\Users:(W))", "acl"),
        );
        expect(aclErr.message).toBe("local-inference:acl");
        expect(aclErr.message).not.toContain("Users");
        expect(aclErr.message).not.toContain("models.lock");

        const internalErr = sanitizeLocalInferenceError(new Error("ENOENT: open /private/host/path/key.pem"));
        expect(internalErr.message).toBe("local-inference:internal");
        expect(internalErr.message).not.toContain("/private/host/path");
    });

    it("verifies cross-platform staged resources.json containing both s2-infer-bridge and s2-infer-bridge.exe", async () => {
        const unixExecutable = path.join(root, "s2-infer-bridge");
        await writeFile(unixExecutable, "signed-unix-sidecar-fixture", { mode: 0o755 });
        await writeManifest({
            resources: {
                "s2-infer-bridge": createHash("sha256")
                    .update(await readFile(unixExecutable))
                    .digest("hex"),
                "s2-infer-bridge.exe": createHash("sha256")
                    .update(await readFile(executable))
                    .digest("hex"),
                "models.lock": createHash("sha256")
                    .update(await readFile(modelsLock))
                    .digest("hex"),
            },
        });

        await expect(verifyLocalInferenceResources({ ...config, executablePath: unixExecutable })).resolves.toEqual({
            executablePath: await realpath(unixExecutable),
            modelsLockPath: await realpath(modelsLock),
        });
        await expect(verifyLocalInferenceResources(config)).resolves.toEqual({
            executablePath: await realpath(executable),
            modelsLockPath: await realpath(modelsLock),
        });
    });
});
