/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { tmpdir } from "node:os";
import path from "node:path";
import type * as ChildProcess from "node:child_process";
import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fetchWhisper, resolveWithin, resolveWithinReal, sourceArchiveFilter } from "./fetch-whisper.js";

// The download shell-out is the seam under test: swap `execFileSync` for a controllable spy so the
// suite can land exact bytes and assert the curl argv without touching the network. The mock is
// hoisted above the module graph, so `fetch-whisper.js` picks up the spy at import time.
type ExecFileSync = typeof ChildProcess.execFileSync;
const execFileSyncSpy = vi.hoisted(() => vi.fn<ExecFileSync>());
vi.mock("node:child_process", async (importOriginal) => {
    const actual = await importOriginal<typeof ChildProcess>();
    return { ...actual, execFileSync: execFileSyncSpy };
});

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

// The download path must reject tampered bytes before anything is extracted or executed. This is
// the negative path for the archive-to-extraction sink: bytes produced by the curl download have
// to match the pinned manifest, and an empty or oversized payload has to abort before extraction.
describe("fetch-whisper download integrity", () => {
    // The downloader writes with `curl --output <archivePath> <url>`; the hoisted spy records the
    // argv and lands controlled bytes at that path. No network, no real curl.
    const stubCurl = (argc: { current: string[] | undefined }, payload: Uint8Array): void => {
        execFileSyncSpy.mockReset();
        execFileSyncSpy.mockImplementation((command: string, args?: readonly string[]) => {
            if (command !== "curl") throw new Error(`unexpected command: ${command}`);
            argc.current = [...(args ?? [])];
            const output = (args ?? [])[(args ?? []).indexOf("--output") + 1];
            writeFileSync(output, payload, { mode: 0o600 });
            return Buffer.alloc(0);
        });
    };

    it("rejects a payload whose SHA-256 does not match the pinned manifest", async () => {
        const argv: { current: string[] | undefined } = { current: undefined };
        // 32 bytes of zeroes will not match any pinned target hash.
        stubCurl(argv, new Uint8Array(32));
        const dir = await mkdtemp(path.join(tmpdir(), ".whisper-dl-"));
        try {
            await expect(fetchWhisper("linux-x64", path.join(dir, "whisper-cli"))).rejects.toThrow(/SHA-256 mismatch/);
            expect(argv.current).toContain(
                "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-ubuntu-x64.tar.gz",
            );
            // The download is pinned to HTTPS + TLS >= 1.2 and never writes outside the temp dir.
            expect(argv.current).toEqual(expect.arrayContaining(["--proto", "=https", "--tlsv1.2"]));
            // No output file should have been produced after a rejected download.
            await expect(readFile(path.join(dir, "whisper-cli"))).rejects.toThrow(/ENOENT/);
        } finally {
            execFileSyncSpy.mockReset();
            await rm(dir, { recursive: true, force: true });
        }
    });

    it("rejects an empty payload before hashing", async () => {
        stubCurl({ current: undefined }, new Uint8Array(0));
        const dir = await mkdtemp(path.join(tmpdir(), ".whisper-dl-"));
        try {
            await expect(fetchWhisper("linux-x64", path.join(dir, "whisper-cli"))).rejects.toThrow(/empty/);
            await expect(readFile(path.join(dir, "whisper-cli"))).rejects.toThrow(/ENOENT/);
        } finally {
            execFileSyncSpy.mockReset();
            await rm(dir, { recursive: true, force: true });
        }
    });

    it("rejects an oversized payload before extraction", async () => {
        // curl is invoked with a hard --max-filesize cap; assert the cap is passed so the shell-out
        // cannot stream an unbounded archive to disk.
        const argv: { current: string[] | undefined } = { current: undefined };
        stubCurl(argv, new Uint8Array(128 * 1024 * 1024 + 1));
        const dir = await mkdtemp(path.join(tmpdir(), ".whisper-dl-"));
        try {
            await expect(fetchWhisper("linux-x64", path.join(dir, "whisper-cli"))).rejects.toThrow(
                /exceeds the 128 MiB limit/,
            );
            const cap = argv.current?.[argv.current.indexOf("--max-filesize") + 1];
            expect(cap).toBe(String(128 * 1024 * 1024));
            await expect(readFile(path.join(dir, "whisper-cli"))).rejects.toThrow(/ENOENT/);
        } finally {
            execFileSyncSpy.mockReset();
            await rm(dir, { recursive: true, force: true });
        }
    });

    it.each(["https://evil.invalid/payload", "linux-x64; touch pwned", "../linux-x64"])(
        "rejects untrusted target input without fetching or executing: %s",
        async (target) => {
            const argv: { current: string[] | undefined } = { current: undefined };
            stubCurl(argv, new Uint8Array(0));
            try {
                await expect(
                    fetchWhisper(target as Parameters<typeof fetchWhisper>[0], path.join(tmpdir(), "whisper-cli")),
                ).rejects.toThrow(/Unsupported Whisper target/);
                // The curl stubs never ran: validation rejects the target before any download.
                expect(argv.current).toBeUndefined();
            } finally {
                execFileSyncSpy.mockReset();
            }
        },
    );
});
