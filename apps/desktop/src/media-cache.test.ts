/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { mkdtemp, writeFile, stat, rm, mkdir, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
    dataSaverModeForEgress,
    egressPercentage,
    isLargeMedia,
    MediaCache,
    nextEgressState,
    pollEgressStatus,
} from "./media-cache.js";

const roots: string[] = [];
afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function tempRoot(): Promise<string> {
    const root = await mkdtemp(path.join(os.tmpdir(), "media-cache-test-"));
    roots.push(root);
    return root;
}

describe("egress policy", () => {
    it("warns at 70% and engages strict mode at 85%", () => {
        expect(dataSaverModeForEgress({ percentage: 69.99 })).toBe("normal");
        expect(dataSaverModeForEgress({ percentage: 70 })).toBe("warning");
        expect(dataSaverModeForEgress({ used: 85, limit: 100 })).toBe("strict");
    });

    it("rejects invalid and out-of-domain data", () => {
        expect(egressPercentage({ percentage: Number.NaN })).toBeUndefined();
        expect(egressPercentage({ used: 1, limit: 0 })).toBeUndefined();
        expect(egressPercentage({ percentage: 200 })).toBe(100);
    });

    it("fails open on network, HTTP, and malformed JSON errors", async () => {
        const offline = vi.fn().mockRejectedValue(new Error("offline"));
        expect(await pollEgressStatus("https://workspace.example", offline)).toBeUndefined();
        expect(await pollEgressStatus("not a url", vi.fn())).toBeUndefined();
        const failed = vi.fn().mockResolvedValue({ ok: false });
        expect(await pollEgressStatus("https://workspace.example", failed)).toBeUndefined();
        const malformed = vi.fn().mockResolvedValue({ ok: true, json: vi.fn().mockRejectedValue(new Error("json")) });
        expect(await pollEgressStatus("https://workspace.example", malformed)).toBeUndefined();
        const invalidShape = vi
            .fn()
            .mockResolvedValue({ ok: true, json: vi.fn().mockResolvedValue({ percentage: "lots" }) });
        expect(await pollEgressStatus("https://workspace.example", invalidShape)).toBeUndefined();
        const empty = vi.fn().mockResolvedValue({ ok: true, json: vi.fn().mockResolvedValue([]) });
        expect(await pollEgressStatus("https://workspace.example", empty)).toBeUndefined();
    });

    it("enforces redirect: error, same-origin, and application/json validation", async () => {
        const validFetch = vi.fn().mockResolvedValue({
            ok: true,
            redirected: false,
            url: "https://workspace.example/_s2/egress-status",
            headers: new Headers({ "content-type": "application/json; charset=utf-8" }),
            json: vi.fn().mockResolvedValue({ percentage: 75 }),
        });
        expect(await pollEgressStatus("https://workspace.example", validFetch)).toEqual({ percentage: 75 });
        expect(validFetch).toHaveBeenCalledWith(new URL("https://workspace.example/_s2/egress-status"), {
            cache: "no-store",
            redirect: "error",
        });

        const redirected = vi.fn().mockResolvedValue({
            ok: true,
            redirected: true,
            url: "https://workspace.example/_s2/egress-status",
            headers: new Headers({ "content-type": "application/json" }),
            json: vi.fn().mockResolvedValue({ percentage: 90 }),
        });
        expect(await pollEgressStatus("https://workspace.example", redirected)).toBeUndefined();

        const crossOrigin = vi.fn().mockResolvedValue({
            ok: true,
            redirected: false,
            url: "https://evil.example/_s2/egress-status",
            headers: new Headers({ "content-type": "application/json" }),
            json: vi.fn().mockResolvedValue({ percentage: 90 }),
        });
        expect(await pollEgressStatus("https://workspace.example", crossOrigin)).toBeUndefined();

        const wrongContentType = vi.fn().mockResolvedValue({
            ok: true,
            redirected: false,
            url: "https://workspace.example/_s2/egress-status",
            headers: new Headers({ "content-type": "text/html" }),
            json: vi.fn().mockResolvedValue({ percentage: 90 }),
        });
        expect(await pollEgressStatus("https://workspace.example", wrongContentType)).toBeUndefined();

        const missingContentType = vi.fn().mockResolvedValue({
            ok: true,
            redirected: false,
            url: "https://workspace.example/_s2/egress-status",
            headers: new Headers(),
            json: vi.fn().mockResolvedValue({ percentage: 90 }),
        });
        expect(await pollEgressStatus("https://workspace.example", missingContentType)).toBeUndefined();
    });
});

describe("MediaCache", () => {
    it("persists metadata and evicts the least-recently-used file", async () => {
        const root = await tempRoot();
        const first = path.join(root, "one");
        const second = path.join(root, "two");
        await writeFile(first, "one");
        await writeFile(second, "two");
        const cache = new MediaCache(root, 6);
        await cache.init();
        const firstPath = await cache.put("one", Buffer.from("one"), 3);
        const secondPath = await cache.put("two", Buffer.from("two"), 3);
        expect(await cache.get("one")).toEqual(Buffer.from("one"));
        const thirdPath = await cache.put("three", Buffer.from("three"), 3);
        await expect(stat(secondPath)).rejects.toMatchObject({ code: "ENOENT" });
        expect(await cache.get("one")).toEqual(Buffer.from("one"));
        expect(await cache.get("three")).toEqual(Buffer.from("three"));
        expect(firstPath).not.toBe(thirdPath);

        const reloaded = new MediaCache(root, 6);
        await reloaded.init();
        expect(await reloaded.get("one")).toEqual(Buffer.from("one"));
    });

    it("survives a corrupt manifest without blocking startup", async () => {
        const root = await tempRoot();
        const cache = new MediaCache(root, 10);
        await cache.put("seed", Buffer.from("1"), 1);
        await writeFile(path.join(root, "MediaCache", "manifest.json"), "{");
        await expect(cache.init()).resolves.toBeUndefined();
        expect(await cache.get("seed")).toBeUndefined();
    });

    it("requires explicit confirmation only above 10MB", () => {
        expect(isLargeMedia(10 * 1024 * 1024)).toBe(false);
        expect(isLargeMedia(`${10 * 1024 * 1024 + 1}`)).toBe(true);
        expect(isLargeMedia(undefined)).toBe(false);
    });

    it("rejects traversal, absolute, Windows-separator, and malformed numeric manifest entries without deleting external files", async () => {
        const root = await tempRoot();
        const outside = path.join(root, "outside.txt");
        await writeFile(outside, "keep-me");
        const cacheDir = path.join(root, "MediaCache");
        await mkdir(cacheDir, { recursive: true });
        await writeFile(
            path.join(cacheDir, "manifest.json"),
            JSON.stringify({
                traversal: { path: "../outside.txt", size: 7, lastAccessed: 1 },
                abs: { path: outside, size: 7, lastAccessed: 2 },
                win: { path: "..\\outside.txt", size: 7, lastAccessed: 3 },
                badSize: { path: "valid-name", size: -5, lastAccessed: 4 },
                nanSize: { path: "valid-name-2", size: "100", lastAccessed: 5 },
            }),
        );

        const cache = new MediaCache(root, 4);
        await cache.init();
        expect(await cache.get("traversal")).toBeUndefined();
        expect(await cache.get("abs")).toBeUndefined();
        expect(await cache.get("win")).toBeUndefined();
        expect(await cache.get("badSize")).toBeUndefined();
        expect(await cache.get("nanSize")).toBeUndefined();

        await cache.put("item", Buffer.from("12345"), 5);
        await expect(stat(outside)).resolves.toBeDefined();
    });

    it("rejects symlink entries inside MediaCache and leaves symlink targets untouched", async () => {
        const root = await tempRoot();
        const target = path.join(root, "secret-target.txt");
        await writeFile(target, "secret");
        const cacheDir = path.join(root, "MediaCache");
        await mkdir(cacheDir, { recursive: true });
        await symlink(target, path.join(cacheDir, "linked-entry"));
        await writeFile(
            path.join(cacheDir, "manifest.json"),
            JSON.stringify({
                linked: { path: "linked-entry", size: 6, lastAccessed: 1 },
            }),
        );

        const cache = new MediaCache(root, 4);
        await cache.init();
        expect(await cache.get("linked")).toBeUndefined();
        await expect(stat(target)).resolves.toBeDefined();
    });

    it("fails open to normal on startup and retains last known egress state on polling failure", () => {
        expect(nextEgressState(undefined, undefined)).toEqual({ mode: "normal" });
        const previous = { mode: "warning" as const, status: { percentage: 75 } };
        expect(nextEgressState(undefined, previous)).toEqual(previous);
        expect(nextEgressState({ percentage: 10 }, previous)).toEqual({
            mode: "normal",
            status: { percentage: 10 },
        });
    });
});
