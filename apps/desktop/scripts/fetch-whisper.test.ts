/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { tmpdir } from "node:os";
import path from "node:path";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { fetchWhisper, resolveWithin, resolveWithinReal, sourceArchiveFilter } from "./fetch-whisper.js";

// The extraction path feeds a CMake configure/build, so containment is a security boundary:
// archive members must never be able to steer us outside the temporary download directory.
describe("fetch-whisper path containment", () => {
    // Portable fixture root: the assertions are about containment, not a specific location.
    const root = path.join(tmpdir(), ".whisper-fetch-abc");

    it("resolves a normal member inside the download directory", () => {
        expect(resolveWithin(root, "whisper-cli")).toBe(path.join(root, "whisper-cli"));
        expect(resolveWithin(root, "whisper.cpp-v1.7.4", "CMakeLists.txt")).toBe(
            path.join(root, "whisper.cpp-v1.7.4", "CMakeLists.txt"),
        );
    });

    it("rejects parent traversal members", () => {
        expect(() => resolveWithin(root, "../escaped.bin")).toThrow(/outside the download directory/);
        expect(() => resolveWithin(root, "whisper.cpp-v1.7.4", "../../escaped.bin")).toThrow(
            /outside the download directory/,
        );
    });

    it("rejects absolute member paths", () => {
        expect(() => resolveWithin(root, "/etc/passwd")).toThrow(/outside the download directory/);
    });

    it("rejects the directory itself so a member always names a real entry", () => {
        expect(() => resolveWithin(root)).toThrow(/outside the download directory/);
    });
});

describe("fetch-whisper symlink-safe containment", () => {
    let base: string;

    beforeEach(async () => {
        base = await mkdtemp(path.join(tmpdir(), ".whisper-real-"));
    });

    afterEach(async () => {
        await rm(base, { recursive: true, force: true });
    });

    it("resolves a real file inside the download directory", async () => {
        const inside = path.join(base, "whisper.cpp-b5907");
        await mkdir(inside, { recursive: true });
        const file = path.join(inside, "CMakeLists.txt");
        await writeFile(file, "cmake_minimum_required(VERSION 3.10)");
        await expect(resolveWithinReal(base, "whisper.cpp-b5907", "CMakeLists.txt")).resolves.toBe(file);
    });

    it("refuses a symlinked member that points outside the download directory", async () => {
        const outside = await mkdtemp(path.join(tmpdir(), ".whisper-outside-"));
        try {
            const secret = path.join(outside, "secret.bin");
            await writeFile(secret, "SENSITIVE");
            // a legitimately-named file that lexically lives inside base but is a symlink to outside
            await symlink(secret, path.join(base, "whisper-cli"));
            // lexical check passes, but the realpath check must refuse it
            expect(() => resolveWithin(base, "whisper-cli")).not.toThrow();
            await expect(resolveWithinReal(base, "whisper-cli")).rejects.toThrow(/outside the download directory/);
        } finally {
            await rm(outside, { recursive: true, force: true });
        }
    });

    it("refuses a symlinked parent directory that escapes the download directory", async () => {
        const outside = await mkdtemp(path.join(tmpdir(), ".whisper-outdir-"));
        try {
            await writeFile(path.join(outside, "CMakeLists.txt"), "evil");
            // base/release is a symlink to the outside dir, so base/release/CMakeLists.txt escapes
            await symlink(outside, path.join(base, "whisper.cpp-b5907"));
            await expect(resolveWithinReal(base, "whisper.cpp-b5907", "CMakeLists.txt")).rejects.toThrow(
                /outside the download directory/,
            );
        } finally {
            await rm(outside, { recursive: true, force: true });
        }
    });
});

describe("fetch-whisper tar entry filter", () => {
    const root = "whisper.cpp-b5907/";
    const filter = sourceArchiveFilter(root);

    it("accepts regular files under the release root only", () => {
        expect(filter("whisper.cpp-b5907", { type: "File" })).toBe(true);
        expect(filter("whisper.cpp-b5907/CMakeLists.txt", { type: "File" })).toBe(true);
        expect(filter("./whisper.cpp-b5907/src/whisper.cpp", { type: "File" })).toBe(true);
        expect(filter("other/file", { type: "File" })).toBe(false);
        expect(filter("whisper.cpp-b5907/../escape", { type: "File" })).toBe(false);
    });

    it("rejects symlink and hardlink members outright", () => {
        expect(filter("whisper.cpp-b5907/link", { type: "SymbolicLink" })).toBe(false);
        // a hardlink whose linkpath escapes must never be extracted
        expect(filter("whisper.cpp-b5907/hard", { type: "Link" })).toBe(false);
    });
});

// The download path must reject tampered bytes before anything reaches the filesystem. This is
// the negative path for the body-to-disk sink: a mismatch between the fetched payload and the
// pinned manifest hash has to abort the write, not merely warn.
describe("fetch-whisper download integrity", () => {
    it("rejects a payload whose SHA-256 does not match the pinned manifest", async () => {
        const originalFetch = globalThis.fetch;
        let requested = "";
        // 32 bytes of zeroes will not match any pinned target hash.
        globalThis.fetch = async (input) => {
            requested = input instanceof Request ? input.url : String(input);
            return new Response(new Uint8Array(32), { status: 200 });
        };
        const dir = await mkdtemp(path.join(tmpdir(), ".whisper-dl-"));
        try {
            await expect(fetchWhisper("linux-x64", path.join(dir, "whisper-cli"))).rejects.toThrow(/SHA-256 mismatch/);
            expect(requested).toBe(
                "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-ubuntu-x64.tar.gz",
            );
            // No output file should have been produced after a rejected download.
            await expect(readFile(path.join(dir, "whisper-cli"))).rejects.toThrow(/ENOENT/);
        } finally {
            globalThis.fetch = originalFetch;
            await rm(dir, { recursive: true, force: true });
        }
    });

    it("rejects an empty payload before hashing", async () => {
        const originalFetch = globalThis.fetch;
        globalThis.fetch = async () => new Response(new Uint8Array(0), { status: 200 });
        const dir = await mkdtemp(path.join(tmpdir(), ".whisper-dl-"));
        try {
            await expect(fetchWhisper("linux-x64", path.join(dir, "whisper-cli"))).rejects.toThrow(/empty/);
        } finally {
            globalThis.fetch = originalFetch;
            await rm(dir, { recursive: true, force: true });
        }
    });

    it("rejects an oversized declared payload before reading its body", async () => {
        const originalFetch = globalThis.fetch;
        globalThis.fetch = async () =>
            new Response(new Uint8Array(0), {
                status: 200,
                headers: { "Content-Length": String(128 * 1024 * 1024 + 1) },
            });
        const dir = await mkdtemp(path.join(tmpdir(), ".whisper-dl-"));
        try {
            await expect(fetchWhisper("linux-x64", path.join(dir, "whisper-cli"))).rejects.toThrow(
                /exceeds the 128 MiB limit/,
            );
            await expect(readFile(path.join(dir, "whisper-cli"))).rejects.toThrow(/ENOENT/);
        } finally {
            globalThis.fetch = originalFetch;
            await rm(dir, { recursive: true, force: true });
        }
    });

    it.each(["https://evil.invalid/payload", "linux-x64; touch pwned", "../linux-x64"])(
        "rejects untrusted target input without fetching or executing: %s",
        async (target) => {
            const originalFetch = globalThis.fetch;
            let called = false;
            globalThis.fetch = async () => {
                called = true;
                return new Response(new Uint8Array(0), { status: 200 });
            };
            try {
                await expect(
                    fetchWhisper(target as Parameters<typeof fetchWhisper>[0], path.join(tmpdir(), "whisper-cli")),
                ).rejects.toThrow(/Unsupported Whisper target/);
                expect(called).toBe(false);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    );
});
