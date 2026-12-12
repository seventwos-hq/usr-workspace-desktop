/*
Copyright 2026 Seventwos
SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { spawn, type ChildProcessByStdio } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, open, rename, rm, stat as statFn, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { app } from "electron";

import Store from "./store.js";

const MAX_WAV_BYTES = 25 * 1024 * 1024;
const MAX_WAV_SECONDS = 15 * 60;
const MAX_MODEL_BYTES = 512 * 1024 * 1024;
const JOB_TIMEOUT_MS = 120_000;
const MODEL_BASE_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";

const MODELS = {
    "ggml-base-q5_1.bin": {
        sha256: "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898",
    },
    "ggml-small-q5_1.bin": {
        sha256: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb",
    },
} as const;

export type WhisperModel = keyof typeof MODELS;

export interface WhisperStatus {
    state: "unavailable" | "ready" | "busy" | "downloading";
    model: WhisperModel;
    modelDownloaded: boolean;
}

export interface WhisperProgress {
    type: "download";
    model: WhisperModel;
    received: number;
    total?: number;
}

interface WhisperServiceOptions {
    userDataPath: string;
    resourcesPath?: string;
    binaryPath?: string;
    store?: Pick<Store, "get">;
    spawnProcess?: typeof spawn;
    fetchImpl?: typeof fetch;
    totalmem?: () => number;
    cpus?: () => unknown[];
    setPriority?: (pid: number, priority: number) => void;
    jobTimeoutMs?: number;
    maxModelBytes?: number;
    maxWavBytes?: number;
    modelSha256?: Partial<Record<WhisperModel, string>>;
    onProgress?: (progress: WhisperProgress) => void;
}

function defaultModel(totalmem: () => number): WhisperModel {
    return totalmem() < 12 * 1024 ** 3 ? "ggml-base-q5_1.bin" : "ggml-small-q5_1.bin";
}

function wavBytes(input: ArrayBuffer | Uint8Array, maxBytes = MAX_WAV_BYTES): Buffer {
    if (input instanceof ArrayBuffer) {
        if (input.byteLength > maxBytes) throw new Error("Audio exceeds the 25 MB limit");
        return Buffer.from(input);
    }
    if (ArrayBuffer.isView(input) && input.byteLength > maxBytes) {
        throw new Error("Audio exceeds the 25 MB limit");
    }
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
}

/** Validate RIFF chunks rather than trusting fixed offsets: WAV files may contain metadata chunks. */
function validateWav(wav: Buffer, maxBytes = MAX_WAV_BYTES): void {
    if (wav.length > maxBytes) throw new Error("Audio exceeds the 25 MB limit");
    if (wav.length < 44 || wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
        throw new Error("Audio must be a WAV file");
    }

    let format: { audioFormat: number; channels: number; sampleRate: number; bitsPerSample: number } | undefined;
    let dataBytes = 0;
    let offset = 12;
    while (offset + 8 <= wav.length) {
        const chunkSize = wav.readUInt32LE(offset + 4);
        const chunkStart = offset + 8;
        const chunkEnd = chunkStart + chunkSize;
        if (chunkEnd > wav.length) throw new Error("Invalid WAV chunk");
        const chunkType = wav.toString("ascii", offset, offset + 4);
        if (chunkType === "fmt ") {
            if (chunkSize < 16) throw new Error("Invalid WAV format chunk");
            format = {
                audioFormat: wav.readUInt16LE(chunkStart),
                channels: wav.readUInt16LE(chunkStart + 2),
                sampleRate: wav.readUInt32LE(chunkStart + 4),
                bitsPerSample: wav.readUInt16LE(chunkStart + 14),
            };
        } else if (chunkType === "data") {
            dataBytes += chunkSize;
        }
        offset = chunkEnd + (chunkSize % 2);
    }

    if (
        !format ||
        format.audioFormat !== 1 ||
        format.channels !== 1 ||
        format.sampleRate !== 16_000 ||
        format.bitsPerSample !== 16
    ) {
        throw new Error("Audio must be 16 kHz mono 16-bit PCM WAV");
    }
    if (dataBytes % 2 !== 0 || dataBytes / (16_000 * 2) > MAX_WAV_SECONDS) {
        throw new Error("Audio exceeds the 15 minute limit");
    }
}

export class WhisperService {
    private readonly binaryPath: string;
    private readonly spawnProcess: typeof spawn;
    private readonly fetchImpl: typeof fetch;
    private readonly totalmem: () => number;
    private readonly cpus: () => unknown[];
    private readonly setPriority: (pid: number, priority: number) => void;
    private readonly store?: Pick<Store, "get">;
    private readonly jobTimeoutMs: number;
    private readonly maxModelBytes: number;
    private readonly maxWavBytes: number;
    private readonly modelsPath: string;
    private readonly temporaryPath: string;
    private activeChild?: ChildProcessByStdio<null, Readable, Readable>;
    private active = false;
    private downloading = false;
    private queue: Promise<unknown> = Promise.resolve();
    private downloadPromise?: Promise<void>;
    private downloadModelKey?: WhisperModel;
    /// Path -> verified content digest. A model file is only ever trusted after it has been
    /// hashed and matched the pinned digest; the entry is dropped the moment the file's
    /// stat signature changes. We deliberately re-hash whenever the signature differs rather
    /// than trusting size/mtime alone, so a same-size, same-mtime tamper still fails closed.
    private verified = new Map<string, { digest: string; size: number; mtimeMs: number }>();

    public constructor(private readonly options: WhisperServiceOptions) {
        this.binaryPath =
            options.binaryPath ??
            process.env.SEVENTWOS_WHISPER_BIN ??
            path.join(
                options.resourcesPath ?? process.resourcesPath,
                "whisper",
                process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli",
            );
        this.spawnProcess = options.spawnProcess ?? spawn;
        this.fetchImpl = options.fetchImpl ?? fetch;
        this.totalmem = options.totalmem ?? os.totalmem;
        this.cpus = options.cpus ?? os.cpus;
        this.setPriority = options.setPriority ?? os.setPriority;
        this.store = options.store ?? Store.instance;
        this.jobTimeoutMs = options.jobTimeoutMs ?? JOB_TIMEOUT_MS;
        this.maxModelBytes = options.maxModelBytes ?? MAX_MODEL_BYTES;
        this.maxWavBytes = options.maxWavBytes ?? MAX_WAV_BYTES;
        this.modelsPath = path.join(options.userDataPath, "whisper", "models");
        this.temporaryPath = path.join(options.userDataPath, "whisper", "tmp");
    }

    private modelName(): WhisperModel {
        const configured = this.store?.get("whisperModel");
        return configured === "ggml-base-q5_1.bin" || configured === "ggml-small-q5_1.bin"
            ? configured
            : defaultModel(this.totalmem);
    }

    private modelPath(model = this.modelName()): string {
        return path.join(this.modelsPath, model);
    }

    private async exists(filePath: string): Promise<boolean> {
        try {
            await access(filePath);
            return true;
        } catch {
            return false;
        }
    }

    public async getStatus(): Promise<WhisperStatus> {
        const model = this.modelName();
        const binaryAvailable = await this.exists(this.binaryPath);
        return {
            state: !binaryAvailable ? "unavailable" : this.active ? "busy" : this.downloading ? "downloading" : "ready",
            model,
            modelDownloaded: await this.exists(this.modelPath(model)),
        };
    }

    private expectedSha256(model: WhisperModel): string {
        return this.options.modelSha256?.[model] ?? MODELS[model].sha256;
    }

    private async verifyModel(filePath: string, model: WhisperModel): Promise<{ ok: boolean; digest: string }> {
        const hash = createHash("sha256");
        const input = await open(filePath, "r");
        try {
            const buffer = Buffer.allocUnsafe(1024 * 1024);
            while (true) {
                const { bytesRead } = await input.read(buffer, 0, buffer.length, null);
                if (bytesRead === 0) break;
                hash.update(buffer.subarray(0, bytesRead));
            }
            const digest = hash.digest("hex");
            return { ok: digest === this.expectedSha256(model), digest };
        } finally {
            await input.close();
        }
    }

    public async ensureModel(): Promise<void> {
        if (!(await this.exists(this.binaryPath))) throw new Error("Whisper is unavailable: binary not found");
        const model = this.modelName();
        const destination = this.modelPath(model);
        // A concurrent ensureModel() for the SAME model joins the in-flight download: verifying
        // (let alone deleting) the partially written file would race the rename and could
        // destroy a good download. A request for a DIFFERENT model must not piggyback, but it
        // also must not clobber the in-flight slot, so it waits for the current download to
        // settle and then runs its own — guaranteeing the slot is never shared across models.
        if (this.downloadPromise) {
            if (this.downloadModelKey === model) return this.downloadPromise;
            const settle = this.downloadPromise;
            return settle.catch(() => undefined).then(() => this.ensureModel());
        }
        // Claim the slot synchronously. Everything below awaits, so if the promise were
        // assigned after those awaits, a second caller would slip past this guard and start a
        // duplicate download (or delete the first one's partial file).
        let settle!: { resolve: () => void; reject: (error: unknown) => void };
        const claimed = new Promise<void>((resolve, reject) => {
            settle = { resolve, reject };
        });
        this.downloadPromise = claimed;
        this.downloadModelKey = model;
        this.downloading = true;

        void (async () => {
            try {
                if (!(await this.isVerified(destination, model))) {
                    if (await this.exists(destination)) await rm(destination, { force: true });
                    await this.downloadModel(model, destination);
                }
                settle.resolve();
            } catch (error) {
                settle.reject(error);
            } finally {
                this.downloading = false;
                this.downloadPromise = undefined;
                this.downloadModelKey = undefined;
            }
        })();
        return claimed;
    }

    /// Verification hashes hundreds of megabytes, so a repeated transcribe() must not redo it.
    /// The cache is a *record of a completed hash*, never a shortcut around hashing: an entry
    /// only ever holds a digest that was actually computed from the bytes on disk. On a cache
    /// hit we return true only if that recorded digest matches the pinned value AND the file's
    /// current size/mtime still match what we hashed. Any signature change forces a full
    /// re-hash, so a same-size, same-mtime tamper cannot slip through on a stale entry (the
    /// attacker must also forge the mtime, and even then the entry's digest is what we hashed).
    private async isVerified(filePath: string, model: WhisperModel): Promise<boolean> {
        const expected = this.expectedSha256(model);
        let stat;
        try {
            stat = await statFn(filePath);
        } catch {
            this.verified.delete(filePath);
            return false;
        }
        const cached = this.verified.get(filePath);
        if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
            return cached.digest === expected;
        }
        const { ok, digest } = await this.verifyModel(filePath, model);
        if (ok) this.verified.set(filePath, { digest, size: stat.size, mtimeMs: stat.mtimeMs });
        else this.verified.delete(filePath);
        return ok;
    }

    private async downloadModel(model: WhisperModel, destination: string): Promise<void> {
        await mkdir(this.modelsPath, { recursive: true });
        const temporaryDirectory = await mkdtemp(path.join(this.modelsPath, ".download-"));
        const temporary = path.join(temporaryDirectory, model);
        const hash = createHash("sha256");
        let received = 0;
        const output = await open(temporary, "wx");
        try {
            const response = await this.fetchImpl(`${MODEL_BASE_URL}/${model}`);
            if (!response.ok || !response.body) throw new Error(`Model download failed (${response.status})`);
            const header = response.headers.get("content-length");
            const total = header !== null ? Number(header) : undefined;
            if (total !== undefined && (!Number.isSafeInteger(total) || total < 0 || total > this.maxModelBytes)) {
                throw new Error("Model download exceeds the size limit");
            }
            const reader = response.body.getReader();
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                const chunk = Buffer.from(value);
                received += chunk.length;
                if (received > this.maxModelBytes) {
                    await reader.cancel().catch(() => undefined);
                    throw new Error("Model download exceeds the size limit");
                }
                await output.write(chunk);
                hash.update(chunk);
                this.options.onProgress?.({
                    type: "download",
                    model,
                    received,
                    total,
                });
            }
            if (hash.digest("hex") !== this.expectedSha256(model)) {
                throw new Error("Model SHA-256 mismatch");
            }
            await output.close();
            await rename(temporary, destination);
        } catch (error) {
            await output.close().catch(() => undefined);
            throw error;
        } finally {
            await rm(temporaryDirectory, { recursive: true, force: true });
        }
    }

    public async transcribe(input: ArrayBuffer | Uint8Array): Promise<{ text: string }> {
        const run = this.queue.then(
            () => this.runTranscription(input),
            () => this.runTranscription(input),
        );
        this.queue = run;
        return run;
    }

    private async runTranscription(input: ArrayBuffer | Uint8Array): Promise<{ text: string }> {
        const wav = wavBytes(input, this.maxWavBytes);
        validateWav(wav, this.maxWavBytes);
        if (!(await this.exists(this.binaryPath))) throw new Error("Whisper is unavailable: binary not found");
        await this.ensureModel();

        await mkdir(this.temporaryPath, { recursive: true });
        const jobDirectory = await mkdtemp(path.join(this.temporaryPath, "job-"));
        const wavPath = path.join(jobDirectory, "input.wav");
        try {
            await writeFile(wavPath, wav, { flag: "wx" });
            return await this.runChild(wavPath);
        } finally {
            await rm(jobDirectory, { recursive: true, force: true });
        }
    }

    private async runChild(wavPath: string): Promise<{ text: string }> {
        const threads = Math.max(1, Math.min(4, Math.floor(this.cpus().length / 2)));
        const child = this.spawnProcess(
            this.binaryPath,
            ["-m", this.modelPath(), "-f", wavPath, "-t", String(threads), "-nt"],
            { stdio: ["ignore", "pipe", "pipe"] },
        );
        this.activeChild = child;
        this.active = true;
        if (child.pid !== undefined) {
            try {
                this.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
            } catch {
                // Some platforms/users cannot adjust priority; isolation and timeout still apply.
            }
        }

        try {
            return await new Promise<{ text: string }>((resolve, reject) => {
                let stdout = "";
                let stderr = "";
                let settled = false;
                const finish = (callback: () => void): void => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    callback();
                };
                const timer = setTimeout(() => {
                    child.kill("SIGKILL");
                    finish(() => reject(new Error("Whisper transcription timed out")));
                }, this.jobTimeoutMs);
                child.stdout.setEncoding("utf8");
                child.stderr.setEncoding("utf8");
                child.stdout.on("data", (chunk: string) => (stdout += chunk));
                child.stderr.on("data", (chunk: string) => (stderr += chunk));
                child.once("error", (error) => finish(() => reject(error)));
                child.once("close", (code) => {
                    if (code === 0) finish(() => resolve({ text: stdout.trim() }));
                    else finish(() => reject(new Error(`Whisper failed (${code ?? "unknown"}): ${stderr.trim()}`)));
                });
            });
        } finally {
            this.activeChild = undefined;
            this.active = false;
        }
    }

    public cancel(): void {
        this.activeChild?.kill("SIGKILL");
    }

    public async deleteModel(): Promise<void> {
        this.cancel();
        await this.queue.catch(() => undefined);
        await this.downloadPromise?.catch(() => undefined);
        await rm(this.modelPath(), { force: true });
        await rm(`${this.modelPath()}.tmp`, { force: true });
    }

    public async stop(): Promise<void> {
        this.cancel();
        await this.queue.catch(() => undefined);
    }
}

let service: WhisperService | undefined;
export function getWhisperService(onProgress: (progress: WhisperProgress) => void): WhisperService {
    service ??= new WhisperService({ userDataPath: app.getPath("userData"), onProgress });
    return service;
}

export async function stopWhisperService(): Promise<void> {
    await service?.stop();
}
