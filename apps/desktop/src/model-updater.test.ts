/*
Copyright 2026 Seventwos
SPDX-License-Identifier: AGPL-3.0-only
*/

import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os, { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { detectModelHardwareTier, ModelUpdater, parseSignedModelManifest, type ModelDelta } from "./model-updater.js";

const pair = generateKeyPairSync("ed25519");
const publicKey = pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex");
const hash = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex");
function signed(fields: Record<string, unknown> = {}, deltas?: ModelDelta[]): Record<string, unknown> {
    const unsigned = {
        format: "s2-model-delta-v1",
        model: "s2",
        version: "2.0",
        minimumTier: "base",
        deltas: deltas ?? [
            { path: "model.bin", url: "https://downloads.seventwos.com/model.bin", size_bytes: 3, sha256: hash("new") },
            {
                path: "LICENSE",
                url: "https://downloads.seventwos.com/LICENSE",
                size_bytes: 12,
                sha256: hash("OpenMDW-1.1\n"),
            },
            { path: "NOTICE", url: "https://downloads.seventwos.com/NOTICE", size_bytes: 7, sha256: hash("notice\n") },
        ],
        ...fields,
    };
    return {
        ...unsigned,
        signature: sign(null, Buffer.from(JSON.stringify(unsigned)), pair.privateKey).toString("hex"),
    };
}
const requestUrl = (input: string | URL | Request): string =>
    typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

function fetchValues(values: Record<string, string>): typeof fetch {
    return (async (input: string | URL | Request) => {
        const url = requestUrl(input);
        return new Response(values[url] ?? "missing", { status: url in values ? 200 : 404 });
    }) as typeof fetch;
}

describe("model updater", () => {
    const dirs: string[] = [];
    afterEach(async () => {
        await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
    });
    async function setup(): Promise<string> {
        const dir = await mkdtemp(path.join(tmpdir(), "model-updater-"));
        dirs.push(dir);
        return dir;
    }
    const blobs: Record<string, string> = {
        "https://downloads.seventwos.com/model.bin": "new",
        "https://downloads.seventwos.com/LICENSE": "OpenMDW-1.1\n",
        "https://downloads.seventwos.com/NOTICE": "notice\n",
    };

    it("detects explicit hardware tiers at the boundaries", () => {
        expect(detectModelHardwareTier(7 * 1024 ** 3, 8)).toBe("unsupported");
        expect(detectModelHardwareTier(8 * 1024 ** 3, 4)).toBe("base");
        expect(detectModelHardwareTier(16 * 1024 ** 3, 8)).toBe("enhanced");
    });
    it("rejects malformed manifests and signature mismatch", () => {
        expect(() => parseSignedModelManifest({ ...signed(), extra: true }, publicKey)).toThrow("malformed-manifest");
        expect(() => parseSignedModelManifest({ ...signed(), model: "tampered" }, publicKey)).toThrow(
            "signature-mismatch",
        );
        expect(() => parseSignedModelManifest({ ...signed(), signature: "0".repeat(128) }, publicKey)).toThrow(
            "signature-mismatch",
        );
    });
    it("rejects hash mismatch", async () => {
        const updater = new ModelUpdater({
            root: await setup(),
            publicKey,
            fetchImpl: fetchValues(blobs),
            healthcheck: async () => true,
        });
        const manifest = signed({}, [
            {
                path: "model.bin",
                url: "https://downloads.seventwos.com/model.bin",
                size_bytes: 3,
                sha256: hash("not-new"),
            },
            {
                path: "LICENSE",
                url: "https://downloads.seventwos.com/LICENSE",
                size_bytes: 12,
                sha256: hash("OpenMDW-1.1\n"),
            },
            { path: "NOTICE", url: "https://downloads.seventwos.com/NOTICE", size_bytes: 7, sha256: hash("notice\n") },
        ]);
        await expect(updater.apply(manifest)).rejects.toThrow("hash-mismatch");
    });
    it("atomically installs a signed delta", async () => {
        const root = await setup();
        const current = path.join(root, "current");
        await mkdir(current);
        await writeFile(path.join(current, "model.bin"), "old");
        const updater = new ModelUpdater({
            root,
            publicKey,
            fetchImpl: fetchValues(blobs),
            totalmem: () => 8 * 1024 ** 3,
            cpus: () => Array(4) as os.CpuInfo[],
            healthcheck: async () => true,
        });
        await expect(updater.apply(signed())).resolves.toEqual({ tier: "base", version: "2.0" });
        expect(await readFile(path.join(current, "model.bin"), "utf8")).toBe("new");
    });
    it("rolls back on health or OOM failure", async () => {
        const root = await setup();
        const current = path.join(root, "current");
        await mkdir(current);
        await writeFile(path.join(current, "model.bin"), "old");
        const updater = new ModelUpdater({
            root,
            publicKey,
            fetchImpl: fetchValues(blobs),
            healthcheck: async () => false,
            totalmem: () => 8 * 1024 ** 3,
            cpus: () => Array(4) as os.CpuInfo[],
        });
        await expect(updater.apply(signed())).rejects.toThrow("healthcheck-failed");
        expect(await readFile(path.join(current, "model.bin"), "utf8")).toBe("old");
        const oom = new ModelUpdater({
            root,
            publicKey,
            fetchImpl: fetchValues(blobs),
            healthcheck: async () => {
                throw new RangeError("OOM");
            },
        });
        await expect(oom.apply(signed())).rejects.toThrow("OOM");
        expect(await readFile(path.join(current, "model.bin"), "utf8")).toBe("old");
    });
    it("rejects missing LICENSE and NOTICE", async () => {
        for (const required of ["LICENSE", "NOTICE"]) {
            const deltas = (signed().deltas as ModelDelta[]).filter((delta) => delta.path !== required);
            const updater = new ModelUpdater({
                root: await setup(),
                publicKey,
                fetchImpl: fetchValues(blobs),
                healthcheck: async () => true,
            });
            await expect(updater.apply(signed({}, deltas))).rejects.toThrow(`missing-${required.toLowerCase()}`);
        }
    });
    it("rolls back and reloads when healthcheck rejects the newly swapped target", async () => {
        const root = await setup();
        const current = path.join(root, "current");
        await mkdir(current);
        await writeFile(path.join(current, "model.bin"), "old");
        const healthcheck = vi.fn(
            async (target: string) => (await readFile(path.join(target, "model.bin"), "utf8")) === "old",
        );
        const afterRollback = vi.fn().mockResolvedValue(undefined);
        const updater = new ModelUpdater({
            root,
            publicKey,
            fetchImpl: fetchValues(blobs),
            healthcheck,
            afterRollback,
        });
        await expect(updater.apply(signed())).rejects.toThrow("healthcheck-failed");
        expect(healthcheck).toHaveBeenCalledWith(path.join(root, "current"));
        expect(afterRollback).toHaveBeenCalledWith(path.join(root, "current"));
        expect(await readFile(path.join(current, "model.bin"), "utf8")).toBe("old");
    });

    it("rejects unsafe download URLs and sends the CDN user agent", async () => {
        const unsafe = [
            "http://downloads.seventwos.com/model.bin",
            "file:///tmp/model.bin",
            "https://user:pass@downloads.seventwos.com/model.bin",
            "https://localhost/model.bin",
            "https://127.0.0.1/model.bin",
            "https://192.168.1.1/model.bin",
            "https://models.example/model.bin",
        ];
        for (const url of unsafe) {
            const updater = new ModelUpdater({
                root: await setup(),
                publicKey,
                fetchImpl: fetchValues(blobs),
                healthcheck: async () => true,
            });
            const deltas = (signed().deltas as ModelDelta[]).map((delta) => ({
                ...delta,
                url: delta.path === "model.bin" ? url : delta.url,
            }));
            await expect(updater.apply(signed({}, deltas))).rejects.toThrow("unsafe-url");
        }
        const calls: RequestInit[] = [];
        const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
            calls.push(init ?? {});
            return new Response(blobs[requestUrl(input)] ?? "missing");
        }) as typeof fetch;
        const updater = new ModelUpdater({ root: await setup(), publicKey, fetchImpl, healthcheck: async () => true });
        await expect(updater.apply(signed())).resolves.toBeTruthy();
        expect(calls).toHaveLength(3);
        for (const call of calls) expect(new Headers(call.headers).get("user-agent")).toBe("SeventwosDesktop/1.0");
    });
    it("rejects symlinks copied from current before download", async () => {
        const root = await setup();
        const outside = path.join(root, "outside");
        await mkdir(path.join(root, "current"));
        await writeFile(outside, "safe");
        await symlink(outside, path.join(root, "current", "model.bin"));
        const updater = new ModelUpdater({
            root,
            publicKey,
            fetchImpl: fetchValues(blobs),
            healthcheck: async () => true,
        });
        await expect(updater.apply(signed())).rejects.toThrow("unsafe-symlink");
        expect(await readFile(outside, "utf8")).toBe("safe");
    });
    it("rejects streamed size mismatches and cleans partial downloads", async () => {
        for (const [body, declared, cap, error] of [
            ["toolong", 3, 1024, "download-size-or-hash-mismatch"],
            ["1234", 4, 3, "download-too-large"],
        ] as const) {
            const root = await setup();
            const deltas = (signed().deltas as ModelDelta[]).map((delta) =>
                delta.path === "model.bin" ? { ...delta, size_bytes: declared, sha256: hash(body) } : delta,
            );
            const fetchImpl = (async (input: string | URL | Request) => {
                const value = requestUrl(input).endsWith("/model.bin") ? body : (blobs[requestUrl(input)] ?? "missing");
                return new Response(value);
            }) as typeof fetch;
            const updater = new ModelUpdater({
                root,
                publicKey,
                fetchImpl,
                healthcheck: async () => true,
                maxDownloadBytes: cap,
            });
            await expect(updater.apply(signed({}, deltas))).rejects.toThrow(error);
            expect((await readdir(root)).filter((name) => name.includes(".download-"))).toEqual([]);
            expect((await readdir(root)).some((name) => name.startsWith(".staging-"))).toBe(false);
        }
    });

    it("rejects concurrent updates without corrupting the installed model", async () => {
        const root = await setup();
        const releaseFetch = Promise.withResolvers<void>();
        let paused = true;
        const fetchImpl = (async (input: string | URL | Request) => {
            if (paused) {
                paused = false;
                await releaseFetch.promise;
            }
            return fetchValues(blobs)(input);
        }) as typeof fetch;
        const updater = new ModelUpdater({ root, publicKey, fetchImpl, healthcheck: async () => true });

        const first = updater.apply(signed());
        await vi.waitFor(() => expect(paused).toBe(false));
        await expect(updater.apply(signed())).rejects.toThrow("update-in-progress");
        releaseFetch.resolve();
        await expect(first).resolves.toMatchObject({ version: "2.0" });
        expect(await readFile(path.join(root, "current", "model.bin"), "utf8")).toBe("new");
    });

    it("rejects hardware below the manifest tier", async () => {
        const updater = new ModelUpdater({
            root: await setup(),
            publicKey,
            fetchImpl: fetchValues(blobs),
            healthcheck: async () => true,
            totalmem: () => 4 * 1024 ** 3,
            cpus: () => Array(2) as os.CpuInfo[],
        });
        await expect(updater.apply(signed())).rejects.toThrow("under-spec-tier");
    });
});
