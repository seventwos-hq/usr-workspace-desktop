/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { tmpdir } from "node:os";
import path from "node:path";
import type * as ChildProcess from "node:child_process";
import { writeFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";

import * as tar from "tar";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    extractPrebuiltTarArchive,
    extractZipArchive,
    fetchWhisper,
    installExtractedArtifacts,
    prebuiltArchiveFilter,
    resolveWithin,
    resolveWithinReal,
    sourceArchiveFilter,
} from "./fetch-whisper.js";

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

describe("fetch-whisper prebuilt archive filter", () => {
    const filter = prebuiltArchiveFilter();

    it("accepts whisper-bin-ubuntu-x64 binary and shared libraries", () => {
        expect(filter("whisper-bin-ubuntu-x64/whisper-cli")).toBe(true);
        expect(filter("./whisper-bin-ubuntu-x64/libwhisper.so.1")).toBe(true);
        expect(
            filter("whisper-bin-ubuntu-x64/libwhisper.so", { type: "SymbolicLink", linkpath: "libwhisper.so.1" }),
        ).toBe(true);
    });

    it("rejects hardlinks, absolute paths, parent-traversal entries, and escaping symlinks", () => {
        expect(filter("whisper-bin-ubuntu-x64/libwhisper.so", { type: "Link" })).toBe(false);
        expect(
            filter("whisper-bin-ubuntu-x64/libevil.so", { type: "SymbolicLink", linkpath: "../../etc/passwd" }),
        ).toBe(false);
        expect(filter("whisper-bin-ubuntu-x64/libevil.so", { type: "SymbolicLink", linkpath: "/etc/passwd" })).toBe(
            false,
        );
        expect(
            filter("whisper-bin-ubuntu-x64/libevil.so", {
                type: "SymbolicLink",
                linkpath: "C:\\Windows\\System32\\evil.dll",
            }),
        ).toBe(false);
        expect(filter("whisper-bin-ubuntu-x64/libevil.so", { type: "SymbolicLink", linkpath: "" })).toBe(false);
        expect(filter("whisper-bin-ubuntu-x64/libevil.so", { type: "SymbolicLink" })).toBe(false);
        expect(filter("whisper-bin-ubuntu-x64/libevil.so", { type: "SymbolicLink", linkpath: undefined })).toBe(false);
        expect(
            filter("whisper-bin-ubuntu-x64/libevil.so", {
                type: "SymbolicLink",
                linkpath: null as unknown as string,
            }),
        ).toBe(false);
        expect(filter("../escape")).toBe(false);
        expect(filter("whisper-bin-ubuntu-x64/../../escape")).toBe(false);
        expect(filter("whisper-bin-ubuntu-x64\\..\\..\\escape")).toBe(false);
        expect(filter("/etc/passwd")).toBe(false);
        expect(filter("C:\\Windows\\System32\\evil.dll")).toBe(false);
    });
});

describe("fetch-whisper zip extraction", () => {
    afterEach(() => {
        execFileSyncSpy.mockReset();
    });

    it("prefers bsdtar when available", () => {
        execFileSyncSpy.mockReturnValue(Buffer.alloc(0));
        extractZipArchive("/tmp/a.zip", "/tmp/out", "win32");
        expect(execFileSyncSpy).toHaveBeenCalledTimes(1);
        expect(execFileSyncSpy).toHaveBeenCalledWith("bsdtar", ["-xf", "/tmp/a.zip", "-C", "/tmp/out"], {
            stdio: "inherit",
        });
    });

    it("falls back to tar then PowerShell Expand-Archive on win32 when bsdtar and tar are missing", () => {
        const enoent = Object.assign(new Error("not found"), { code: "ENOENT" });
        execFileSyncSpy.mockImplementation((cmd) => {
            if (cmd === "bsdtar" || cmd === "tar") throw enoent;
            return Buffer.alloc(0);
        });
        extractZipArchive("C:\\tmp\\a'b.zip", "C:\\tmp\\out", "win32");
        expect(execFileSyncSpy).toHaveBeenNthCalledWith(1, "bsdtar", ["-xf", "C:\\tmp\\a'b.zip", "-C", "C:\\tmp\\out"], {
            stdio: "inherit",
        });
        expect(execFileSyncSpy).toHaveBeenNthCalledWith(2, "tar", ["-xf", "C:\\tmp\\a'b.zip", "-C", "C:\\tmp\\out"], {
            stdio: "inherit",
        });
        expect(execFileSyncSpy).toHaveBeenNthCalledWith(
            3,
            "powershell",
            [
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Expand-Archive -LiteralPath 'C:\\tmp\\a''b.zip' -DestinationPath 'C:\\tmp\\out' -Force",
            ],
            { stdio: "inherit" },
        );
    });

    it("falls back to unzip on POSIX when bsdtar is missing", () => {
        const enoent = Object.assign(new Error("not found"), { code: "ENOENT" });
        execFileSyncSpy.mockImplementation((cmd) => {
            if (cmd === "bsdtar") throw enoent;
            return Buffer.alloc(0);
        });
        extractZipArchive("/tmp/a.zip", "/tmp/out", "linux");
        expect(execFileSyncSpy).toHaveBeenNthCalledWith(2, "unzip", ["-q", "/tmp/a.zip", "-d", "/tmp/out"], {
            stdio: "inherit",
        });
    });
});

describe("fetch-whisper extracted artifact installation & negative traversal", () => {
    let base: string;
    let extractDir: string;
    let destDir: string;
    let outsideDir: string;

    beforeEach(async () => {
        base = await mkdtemp(path.join(tmpdir(), ".whisper-install-"));
        extractDir = path.join(base, "extract");
        destDir = path.join(base, "dest");
        outsideDir = path.join(base, "outside");
        await mkdir(extractDir, { recursive: true });
        await mkdir(destDir, { recursive: true });
        await mkdir(outsideDir, { recursive: true });
    });

    afterEach(async () => {
        await rm(base, { recursive: true, force: true });
    });

    it("installs Windows Release/whisper-cli.exe and Release/*.dll", async () => {
        const releaseDir = path.join(extractDir, "Release");
        await mkdir(releaseDir, { recursive: true });
        await writeFile(path.join(releaseDir, "whisper-cli.exe"), "exe-bytes");
        await writeFile(path.join(releaseDir, "whisper.dll"), "whisper-dll");
        await writeFile(path.join(releaseDir, "ggml.dll"), "ggml-dll");
        await writeFile(path.join(releaseDir, "README.txt"), "ignore-me");

        const destination = path.join(destDir, "whisper-cli.exe");
        await installExtractedArtifacts(
            extractDir,
            destination,
            ["Release/whisper-cli.exe", "whisper-cli.exe"],
            /\.dll$/i,
            false,
        );

        expect(await readFile(destination, "utf8")).toBe("exe-bytes");
        expect(await readFile(path.join(destDir, "whisper.dll"), "utf8")).toBe("whisper-dll");
        expect(await readFile(path.join(destDir, "ggml.dll"), "utf8")).toBe("ggml-dll");
        await expect(readFile(path.join(destDir, "README.txt"))).rejects.toThrow(/ENOENT/);
    });

    it("installs Linux whisper-bin-ubuntu-x64/whisper-cli and lib*.so*", async () => {
        const binDir = path.join(extractDir, "whisper-bin-ubuntu-x64");
        await mkdir(binDir, { recursive: true });
        await writeFile(path.join(binDir, "whisper-cli"), "elf-bytes");
        await writeFile(path.join(binDir, "libwhisper.so.1.7.6"), "so-bytes");
        await symlink("libwhisper.so.1.7.6", path.join(binDir, "libwhisper.so.1"));

        const destination = path.join(destDir, "whisper-cli");
        await installExtractedArtifacts(
            extractDir,
            destination,
            ["whisper-bin-ubuntu-x64/whisper-cli", "whisper-cli"],
            /^lib.*\.so(\.|$)/,
            true,
        );

        expect(await readFile(destination, "utf8")).toBe("elf-bytes");
        expect((await stat(destination)).mode & 0o777).toBe(0o755);
        expect(await readFile(path.join(destDir, "libwhisper.so.1.7.6"), "utf8")).toBe("so-bytes");
        expect(await readFile(path.join(destDir, "libwhisper.so.1"), "utf8")).toBe("so-bytes");
    });

    it("installs Linux static build with no shared libraries", async () => {
        const binDir = path.join(extractDir, "whisper-bin-ubuntu-x64");
        await mkdir(binDir, { recursive: true });
        await writeFile(path.join(binDir, "whisper-cli"), "static-elf");

        const destination = path.join(destDir, "whisper-cli");
        await installExtractedArtifacts(
            extractDir,
            destination,
            ["whisper-bin-ubuntu-x64/whisper-cli", "whisper-cli"],
            /^lib.*\.so(\.|$)/,
            true,
        );

        expect(await readFile(destination, "utf8")).toBe("static-elf");
    });

    it("rejects symlinked Release directory escaping extractDir", async () => {
        await writeFile(path.join(outsideDir, "whisper-cli.exe"), "pwned");
        await symlink(outsideDir, path.join(extractDir, "Release"));

        await expect(
            installExtractedArtifacts(
                extractDir,
                path.join(destDir, "whisper-cli.exe"),
                ["Release/whisper-cli.exe", "whisper-cli.exe"],
                /\.dll$/i,
                false,
            ),
        ).rejects.toThrow(/outside the download directory/);
        await expect(readFile(path.join(destDir, "whisper-cli.exe"))).rejects.toThrow(/ENOENT/);
    });

    it("rejects symlinked DLL escaping extractDir", async () => {
        const releaseDir = path.join(extractDir, "Release");
        await mkdir(releaseDir, { recursive: true });
        await writeFile(path.join(releaseDir, "whisper-cli.exe"), "exe-bytes");
        await writeFile(path.join(outsideDir, "secret.dll"), "secret");
        await symlink(path.join(outsideDir, "secret.dll"), path.join(releaseDir, "evil.dll"));

        await expect(
            installExtractedArtifacts(
                extractDir,
                path.join(destDir, "whisper-cli.exe"),
                ["Release/whisper-cli.exe", "whisper-cli.exe"],
                /\.dll$/i,
                false,
            ),
        ).rejects.toThrow(/outside the download directory/);
        await expect(readFile(path.join(destDir, "evil.dll"))).rejects.toThrow(/ENOENT/);
    });

    it("rejects symlinked Linux .so escaping extractDir", async () => {
        const binDir = path.join(extractDir, "whisper-bin-ubuntu-x64");
        await mkdir(binDir, { recursive: true });
        await writeFile(path.join(binDir, "whisper-cli"), "elf-bytes");
        await writeFile(path.join(outsideDir, "libsecret.so"), "secret");
        await symlink(path.join(outsideDir, "libsecret.so"), path.join(binDir, "libevil.so.1"));

        await expect(
            installExtractedArtifacts(
                extractDir,
                path.join(destDir, "whisper-cli"),
                ["whisper-bin-ubuntu-x64/whisper-cli", "whisper-cli"],
                /^lib.*\.so(\.|$)/,
                true,
            ),
        ).rejects.toThrow(/outside the download directory/);
        await expect(readFile(path.join(destDir, "libevil.so.1"))).rejects.toThrow(/ENOENT/);
    });
});

describe("fetch-whisper prebuilt tar archive extraction", () => {
    let base: string;
    let sourceDir: string;
    let extractDir: string;
    let destDir: string;

    beforeEach(async () => {
        base = await mkdtemp(path.join(tmpdir(), ".whisper-tar-"));
        sourceDir = path.join(base, "src");
        extractDir = path.join(base, "extract");
        destDir = path.join(base, "dest");
        await mkdir(sourceDir, { recursive: true });
        await mkdir(extractDir, { recursive: true });
        await mkdir(destDir, { recursive: true });
    });

    afterEach(async () => {
        await rm(base, { recursive: true, force: true });
    });

    it("extracts chained in-directory SONAME symlinks and installs runtime libraries", async () => {
        const binDir = path.join(sourceDir, "whisper-bin-ubuntu-x64");
        await mkdir(binDir, { recursive: true });
        await symlink("libwhisper.so.1.9.6", path.join(binDir, "libwhisper.so.1"));
        await symlink("libwhisper.so.1", path.join(binDir, "libwhisper.so"));
        await symlink("libggml.so.1.0.0", path.join(binDir, "libggml.so.1"));
        await symlink("libggml.so.1", path.join(binDir, "libggml.so"));
        await writeFile(path.join(binDir, "libwhisper.so.1.9.6"), "whisper-so");
        await writeFile(path.join(binDir, "libggml.so.1.0.0"), "ggml-so");
        await writeFile(path.join(binDir, "whisper-cli"), "elf-bytes");

        const archivePath = path.join(base, "release.tar.gz");
        await tar.c({ gzip: true, file: archivePath, cwd: sourceDir }, [
            "whisper-bin-ubuntu-x64/libwhisper.so.1",
            "whisper-bin-ubuntu-x64/libwhisper.so",
            "whisper-bin-ubuntu-x64/libggml.so.1",
            "whisper-bin-ubuntu-x64/libggml.so",
            "whisper-bin-ubuntu-x64/libwhisper.so.1.9.6",
            "whisper-bin-ubuntu-x64/libggml.so.1.0.0",
            "whisper-bin-ubuntu-x64/whisper-cli",
        ]);

        await extractPrebuiltTarArchive(archivePath, extractDir);
        const destination = path.join(destDir, "whisper-cli");
        await installExtractedArtifacts(
            extractDir,
            destination,
            ["whisper-bin-ubuntu-x64/whisper-cli", "whisper-cli"],
            /^lib.*\.so(\.|$)/,
            true,
        );

        expect(await readFile(destination, "utf8")).toBe("elf-bytes");
        expect(await readFile(path.join(destDir, "libwhisper.so"), "utf8")).toBe("whisper-so");
        expect(await readFile(path.join(destDir, "libwhisper.so.1"), "utf8")).toBe("whisper-so");
        expect(await readFile(path.join(destDir, "libggml.so"), "utf8")).toBe("ggml-so");
        expect(await readFile(path.join(destDir, "libggml.so.1"), "utf8")).toBe("ggml-so");
    });

    it("rejects symlinks whose linkpath escapes extractDir", async () => {
        const binDir = path.join(sourceDir, "whisper-bin-ubuntu-x64");
        await mkdir(binDir, { recursive: true });
        await writeFile(path.join(binDir, "whisper-cli"), "elf-bytes");
        await symlink("../../outside/secret.so", path.join(binDir, "libevil.so"));

        const archivePath = path.join(base, "evil.tar.gz");
        await tar.c({ gzip: true, file: archivePath, cwd: sourceDir }, [
            "whisper-bin-ubuntu-x64/whisper-cli",
            "whisper-bin-ubuntu-x64/libevil.so",
        ]);

        await expect(extractPrebuiltTarArchive(archivePath, extractDir)).rejects.toThrow(/Refusing unsafe symlink/);
    });

    it("rejects dangling symlinks that do not target an extracted regular file", async () => {
        const binDir = path.join(sourceDir, "whisper-bin-ubuntu-x64");
        await mkdir(binDir, { recursive: true });
        await writeFile(path.join(binDir, "whisper-cli"), "elf-bytes");
        await symlink("libmissing.so.1", path.join(binDir, "libbroken.so"));

        const archivePath = path.join(base, "dangling.tar.gz");
        await tar.c({ gzip: true, file: archivePath, cwd: sourceDir }, [
            "whisper-bin-ubuntu-x64/whisper-cli",
            "whisper-bin-ubuntu-x64/libbroken.so",
        ]);

        await expect(extractPrebuiltTarArchive(archivePath, extractDir)).rejects.toThrow(
            /Refusing symlink not targeting an extracted regular file/,
        );
        await expect(lstat(path.join(extractDir, "whisper-bin-ubuntu-x64", "libbroken.so"))).rejects.toThrow(/ENOENT/);
    });

    it("leaves no partial symlinks on disk when another symlink in the archive is dangling", async () => {
        const binDir = path.join(sourceDir, "whisper-bin-ubuntu-x64");
        await mkdir(binDir, { recursive: true });
        await writeFile(path.join(binDir, "whisper-cli"), "elf-bytes");
        await writeFile(path.join(binDir, "libwhisper.so.1.9.6"), "whisper-so");
        await symlink("libwhisper.so.1.9.6", path.join(binDir, "libwhisper.so.1"));
        await symlink("libmissing.so.1", path.join(binDir, "libbroken.so"));

        const archivePath = path.join(base, "partial.tar.gz");
        await tar.c({ gzip: true, file: archivePath, cwd: sourceDir }, [
            "whisper-bin-ubuntu-x64/whisper-cli",
            "whisper-bin-ubuntu-x64/libwhisper.so.1.9.6",
            "whisper-bin-ubuntu-x64/libwhisper.so.1",
            "whisper-bin-ubuntu-x64/libbroken.so",
        ]);

        await expect(extractPrebuiltTarArchive(archivePath, extractDir)).rejects.toThrow(
            /Refusing symlink not targeting an extracted regular file/,
        );
        await expect(lstat(path.join(extractDir, "whisper-bin-ubuntu-x64", "libwhisper.so.1"))).rejects.toThrow(
            /ENOENT/,
        );
        await expect(lstat(path.join(extractDir, "whisper-bin-ubuntu-x64", "libbroken.so"))).rejects.toThrow(/ENOENT/);
    });

    it("rejects symlinks targeting a pre-existing file not in the archive or a directory", async () => {
        const binDir = path.join(sourceDir, "whisper-bin-ubuntu-x64");
        await mkdir(path.join(binDir, "subdir"), { recursive: true });
        await writeFile(path.join(binDir, "whisper-cli"), "elf-bytes");
        await symlink("preexisting.so", path.join(binDir, "libpre.so"));
        await symlink("subdir", path.join(binDir, "libdir.so"));

        // Pre-populate extractDir with a file that was NOT in the archive.
        const outBinDir = path.join(extractDir, "whisper-bin-ubuntu-x64");
        await mkdir(outBinDir, { recursive: true });
        await writeFile(path.join(outBinDir, "preexisting.so"), "not-from-archive");

        const preArchive = path.join(base, "preexisting.tar.gz");
        await tar.c({ gzip: true, file: preArchive, cwd: sourceDir }, [
            "whisper-bin-ubuntu-x64/whisper-cli",
            "whisper-bin-ubuntu-x64/libpre.so",
        ]);
        await expect(extractPrebuiltTarArchive(preArchive, extractDir)).rejects.toThrow(
            /Refusing symlink not targeting an extracted regular file/,
        );
        await expect(lstat(path.join(outBinDir, "libpre.so"))).rejects.toThrow(/ENOENT/);

        const dirArchive = path.join(base, "dir-target.tar.gz");
        await tar.c({ gzip: true, file: dirArchive, cwd: sourceDir }, [
            "whisper-bin-ubuntu-x64/whisper-cli",
            "whisper-bin-ubuntu-x64/subdir",
            "whisper-bin-ubuntu-x64/libdir.so",
        ]);
        await expect(extractPrebuiltTarArchive(dirArchive, extractDir)).rejects.toThrow(
            /Refusing symlink not targeting an extracted regular file/,
        );
        await expect(lstat(path.join(outBinDir, "libdir.so"))).rejects.toThrow(/ENOENT/);
    });

    it("normalizes relative symlink targets before creating symlinks on disk", async () => {
        const binDir = path.join(sourceDir, "whisper-bin-ubuntu-x64");
        await mkdir(path.join(binDir, "sub"), { recursive: true });
        await writeFile(path.join(binDir, "whisper-cli"), "elf-bytes");
        await writeFile(path.join(binDir, "libwhisper.so.1.9.6"), "whisper-so");
        await symlink("./sub/../libwhisper.so.1.9.6", path.join(binDir, "libwhisper.so.1"));

        const archivePath = path.join(base, "normalized.tar.gz");
        await tar.c({ gzip: true, file: archivePath, cwd: sourceDir }, [
            "whisper-bin-ubuntu-x64/whisper-cli",
            "whisper-bin-ubuntu-x64/libwhisper.so.1.9.6",
            "whisper-bin-ubuntu-x64/libwhisper.so.1",
        ]);

        await extractPrebuiltTarArchive(archivePath, extractDir);
        const linkPath = path.join(extractDir, "whisper-bin-ubuntu-x64", "libwhisper.so.1");
        expect(await readlink(linkPath)).toBe("libwhisper.so.1.9.6");
        expect(await readFile(linkPath, "utf8")).toBe("whisper-so");
    });
});
