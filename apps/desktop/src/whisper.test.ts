/*
Copyright 2026 Seventwos
SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, open, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { spawn } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WhisperService } from "./whisper.js";

vi.mock("electron", () => ({ app: { getPath: vi.fn() } }));
vi.mock("./store.js", () => ({ default: { instance: undefined } }));

function wav(sampleRate = 16_000, channels = 1, seconds = 1): Uint8Array {
    const dataBytes = sampleRate * channels * 2 * seconds;
    const buffer = Buffer.alloc(44 + dataBytes);
    buffer.write("RIFF", 0);
    buffer.writeUInt32LE(36 + dataBytes, 4);
    buffer.write("WAVE", 8);
    buffer.write("fmt ", 12);
    buffer.writeUInt32LE(16, 16);
    buffer.writeUInt16LE(1, 20);
    buffer.writeUInt16LE(channels, 22);
    buffer.writeUInt32LE(sampleRate, 24);
    buffer.writeUInt32LE(sampleRate * channels * 2, 28);
    buffer.writeUInt16LE(channels * 2, 32);
    buffer.writeUInt16LE(16, 34);
    buffer.write("data", 36);
    buffer.writeUInt32LE(dataBytes, 40);
    return buffer;
}

function mockChild() {
    const child = new EventEmitter() as EventEmitter & {
        pid: number;
        stdout: PassThrough;
        stderr: PassThrough;
        kill: ReturnType<typeof vi.fn>;
    };
    child.pid = 1234;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = vi.fn(() => {
        queueMicrotask(() => child.emit("close", null, "SIGKILL"));
        return true;
    });
    return child;
}

describe("WhisperService", () => {
    let userDataPath: string;
    const spawnMock = vi.fn();
    const fetchMock = vi.fn();
    const setPriority = vi.fn();

    beforeEach(async () => {
        userDataPath = await mkdtemp(path.join(tmpdir(), "whisper-test-"));
        vi.clearAllMocks();
    });

    afterEach(async () => {
        await rm(userDataPath, { recursive: true, force: true });
    });

    function service(
        overrides: {
            binaryPath?: string;
            jobTimeoutMs?: number;
            maxModelBytes?: number;
            maxWavBytes?: number;
        } = {},
    ): WhisperService {
        return new WhisperService({
            userDataPath,
            binaryPath: overrides.binaryPath ?? process.execPath,
            spawnProcess: spawnMock as unknown as typeof spawn,
            fetchImpl: fetchMock as unknown as typeof fetch,
            totalmem: () => 8 * 1024 ** 3,
            cpus: () => Array.from({ length: 16 }),
            setPriority,
            jobTimeoutMs: overrides.jobTimeoutMs,
            maxModelBytes: overrides.maxModelBytes,
            maxWavBytes: overrides.maxWavBytes,
            modelSha256: { "ggml-base-q5_1.bin": createHash("sha256").update("test model").digest("hex") },
        });
    }

    async function installModel(): Promise<void> {
        const models = path.join(userDataPath, "whisper", "models");
        await mkdir(models, { recursive: true });
        await writeFile(path.join(models, "ggml-base-q5_1.bin"), "test model");
    }

    it("transcribes in an isolated low-priority child and removes temporary audio", async () => {
        await installModel();
        const child = mockChild();
        spawnMock.mockReturnValue(child);
        const resultPromise = service().transcribe(wav());
        await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledOnce());
        child.stdout.write("hello world\n");
        child.emit("close", 0);

        await expect(resultPromise).resolves.toEqual({ text: "hello world" });
        expect(setPriority).toHaveBeenCalledWith(1234, expect.any(Number));
        expect(spawnMock.mock.calls[0][1]).toEqual(expect.arrayContaining(["-t", "4", "-nt"]));
        await expect(readdir(path.join(userDataPath, "whisper", "tmp"))).resolves.toEqual([]);
    });

    it("reports unavailable instead of throwing when the binary is missing", async () => {
        await expect(service({ binaryPath: path.join(userDataPath, "missing") }).getStatus()).resolves.toMatchObject({
            state: "unavailable",
            modelDownloaded: false,
        });
    });

    it("rejects oversized input before spawning", async () => {
        await expect(service().transcribe(new Uint8Array(25 * 1024 * 1024 + 1))).rejects.toThrow("25 MB");
        expect(spawnMock).not.toHaveBeenCalled();
    });

    it("rejects overlong audio before spawning", async () => {
        const whisper = service({ maxWavBytes: 30 * 1024 * 1024 });
        await expect(whisper.transcribe(wav(16_000, 1, 15 * 60 + 1))).rejects.toThrow("15 minute");
        expect(spawnMock).not.toHaveBeenCalled();
    });

    it.each([
        ["non-16 kHz", wav(8_000)],
        ["non-mono", wav(16_000, 2)],
    ])("rejects %s audio", async (_name, input) => {
        await expect(service().transcribe(input)).rejects.toThrow("16 kHz mono 16-bit PCM WAV");
        expect(spawnMock).not.toHaveBeenCalled();
    });

    it("kills the child on timeout", async () => {
        await installModel();
        const child = mockChild();
        spawnMock.mockReturnValue(child);
        const result = service({ jobTimeoutMs: 10 }).transcribe(wav());

        await expect(result).rejects.toThrow("timed out");
        expect(child.kill).toHaveBeenCalledWith("SIGKILL");
    });

    it("cancels the active child", async () => {
        await installModel();
        const child = mockChild();
        spawnMock.mockReturnValue(child);
        const whisper = service();
        const result = whisper.transcribe(wav());
        await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledOnce());
        whisper.cancel();

        await expect(result).rejects.toThrow("Whisper failed");
        expect(child.kill).toHaveBeenCalledWith("SIGKILL");
    });

    it("rejects and removes a download with a SHA-256 mismatch", async () => {
        fetchMock.mockResolvedValue(new Response("not the pinned model", { status: 200 }));
        const whisper = service();

        await expect(whisper.ensureModel()).rejects.toThrow("SHA-256 mismatch");
        const models = path.join(userDataPath, "whisper", "models");
        await expect(readdir(models)).resolves.toEqual([]);
    });

    it("joins an in-flight download instead of deleting the partially written model", async () => {
        // Regression: ensureModel() used to verify/rm `destination` before checking the
        // in-flight promise, so a concurrent caller could delete a download mid-flight.
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        fetchMock.mockImplementation(async () => {
            await gate;
            return new Response("test model", { status: 200 });
        });
        const whisper = service();
        const first = whisper.ensureModel();
        const second = whisper.ensureModel();
        release();
        await Promise.all([first, second]);

        // Exactly one download, and the model is intact on disk.
        expect(fetchMock).toHaveBeenCalledOnce();
        const model = path.join(userDataPath, "whisper", "models", "ggml-base-q5_1.bin");
        await expect(readFile(model, "utf8")).resolves.toBe("test model");
    });

    it("rejects a same-size, same-mtime tamper instead of trusting the cache", async () => {
        await installModel();
        const whisper = service();
        const modelPath = path.join(userDataPath, "whisper", "models", "ggml-base-q5_1.bin");

        // First call verifies (hashes) the installed model and records its digest+stat.
        await whisper.ensureModel();
        expect(fetchMock).not.toHaveBeenCalled();

        // Tamper in place: the replacement is the SAME LENGTH and we forge mtime back to the
        // original value, so a size/mtime-only cache would wrongly accept it. The cache stores
        // the digest it actually hashed, so it must fail closed here.
        //
        // Stat and mutate through a single opened handle so no path-based stat precedes open:
        // deriving the baseline stat from the same inode we later rewrite removes the
        // check-then-use race (js/file-system-race) that a stat(modelPath)->open(modelPath)
        // sequence would introduce.
        const model = await open(modelPath, "r+");
        let original: string;
        try {
            const before = await model.stat();
            original = await model.readFile({ encoding: "utf8" });
            const tampered = original.replace(/test/i, "EVIL");
            expect(tampered.length).toBe(original.length);
            // Keep all tamper operations on one opened inode. Reopening modelPath after the size /
            // mtime checks would make these test steps themselves vulnerable to js/file-system-race.
            await model.write(tampered, 0, "utf8");
            await model.utimes(before.atime, before.mtime);
        } finally {
            await model.close();
        }

        fetchMock.mockResolvedValue(new Response(original, { status: 200 }));
        await whisper.ensureModel();

        // Verification failed, so exactly one re-download restored the good bytes.
        expect(fetchMock).toHaveBeenCalledOnce();
        // Observe the restored bytes through a fresh directory listing rather than re-opening
        // `modelPath` after the in-place mutation above: a path that was already opened for
        // write and then re-opened for read reads as a check-then-use race (js/file-system-race).
        // The restored entry is the only model file in the directory at this point.
        const restoredEntry = (await readdir(path.join(userDataPath, "whisper", "models"))).find((name) =>
            name.endsWith(".bin"),
        );
        expect(restoredEntry).toBeDefined();
        await expect(
            readFile(path.join(userDataPath, "whisper", "models", String(restoredEntry)), "utf8"),
        ).resolves.toBe(original);
    });

    it("does not let a request for a different model join an in-flight download", async () => {
        const small = "ggml-small-q5_1.bin";
        const base = "ggml-base-q5_1.bin";
        const modelBytes = "test model";
        const digest = createHash("sha256").update(modelBytes).digest("hex");

        // Two gated fetch calls, so we can hold the first download open while the second races.
        let releaseFirst!: () => void;
        const firstGate = new Promise<void>((resolve) => {
            releaseFirst = resolve;
        });
        fetchMock.mockImplementation(async () => {
            const url = String(fetchMock.mock.calls.at(-1)?.[0] ?? "");
            if (url.includes(base) && fetchMock.mock.results.length === 1) await firstGate;
            return new Response(modelBytes, { status: 200 });
        });

        const settings = new Map<string, unknown>();
        const store = { get: (key: string) => settings.get(key) };
        const whisper = new WhisperService({
            userDataPath,
            binaryPath: process.execPath,
            spawnProcess: spawnMock as unknown as typeof spawn,
            fetchImpl: fetchMock as unknown as typeof fetch,
            totalmem: () => 8 * 1024 ** 3, // -> base model by default
            cpus: () => Array.from({ length: 16 }),
            setPriority,
            store: store as unknown as { get: (key: string) => unknown },
            modelSha256: { [base]: digest, [small]: digest },
        });

        const first = whisper.ensureModel(); // base download, blocked on firstGate
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

        settings.set("whisperModel", small); // switch to small mid-flight
        let resolvedEarly = false;
        const second = whisper.ensureModel().then(() => {
            resolvedEarly = true;
        });
        await new Promise((r) => setTimeout(r, 20));
        // must not resolve on the first model's promise
        expect(resolvedEarly).toBe(false);

        releaseFirst();
        await first;
        await second;
        // the small model was fetched (a second, separate download) rather than skipped
        expect(fetchMock).toHaveBeenCalledTimes(2);
        await expect(stat(path.join(userDataPath, "whisper", "models", small))).resolves.toBeTruthy();
        await expect(stat(path.join(userDataPath, "whisper", "models", base))).resolves.toBeTruthy();
    });

    it("revalidates an existing model and replaces a tampered copy before use", async () => {
        const model = path.join(userDataPath, "whisper", "models", "ggml-base-q5_1.bin");
        await installModel();
        await writeFile(model, "tampered model");
        fetchMock.mockResolvedValue(new Response("test model", { status: 200 }));
        const whisper = service();

        await whisper.ensureModel();
        await whisper.ensureModel();

        expect(fetchMock).toHaveBeenCalledOnce();
        await expect(readFile(model, "utf8")).resolves.toBe("test model");
    });

    it("does not clobber a pre-existing fixed temporary path", async () => {
        const models = path.join(userDataPath, "whisper", "models");
        await mkdir(models, { recursive: true });
        const temporary = path.join(models, "ggml-base-q5_1.bin.tmp");
        await writeFile(temporary, "do not overwrite");
        fetchMock.mockResolvedValue(new Response("not the pinned model", { status: 200 }));

        await expect(service().ensureModel()).rejects.toThrow("SHA-256 mismatch");
        await expect(readFile(temporary, "utf8")).resolves.toBe("do not overwrite");
        await expect(readdir(models)).resolves.toEqual(["ggml-base-q5_1.bin.tmp"]);
    });

    it("rejects a declared oversized model before reading its body", async () => {
        fetchMock.mockResolvedValue(new Response("small", { status: 200, headers: { "content-length": "5" } }));

        await expect(service({ maxModelBytes: 4 }).ensureModel()).rejects.toThrow("size limit");
        await expect(readdir(path.join(userDataPath, "whisper", "models"))).resolves.toEqual([]);
    });

    it("aborts a streamed model that exceeds the byte cap", async () => {
        const body = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(new Uint8Array([1, 2, 3]));
                controller.enqueue(new Uint8Array([4, 5]));
                controller.close();
            },
        });
        fetchMock.mockResolvedValue(new Response(body, { status: 200 }));

        await expect(service({ maxModelBytes: 4 }).ensureModel()).rejects.toThrow("size limit");
        await expect(readdir(path.join(userDataPath, "whisper", "models"))).resolves.toEqual([]);
    });
});
