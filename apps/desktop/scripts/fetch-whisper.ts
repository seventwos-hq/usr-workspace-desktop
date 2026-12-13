#!/usr/bin/env node
/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import * as tar from "tar";

const RELEASE = "b5907";
const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024;
const ROOT = "https://github.com/ggml-org/whisper.cpp/releases/download";
const SOURCE_URL = "https://github.com/ggml-org/whisper.cpp/archive/refs/tags/b5907.tar.gz";
const SOURCE_SHA256 = "6896da37782405144d9c26160d51bac9eca265dfe6b15c744b25342aa46fd56b";
const TARGETS = {
    "win-x64": {
        archive: "whisper-bin-x64.zip",
        member: "whisper-cli.exe",
        sha256: "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b",
    },
    "win-arm64": {
        archive: "whisper-bin-win-cpu-arm64.zip",
        member: "whisper-cli.exe",
        sha256: "4e522946827dcbc517d3cd7ee8d6cfe760e8143076924ac8513622694aa3ccfd",
    },
    "darwin-arm64": {
        archive: "b5907.tar.gz",
        member: "build/bin/whisper-cli",
        sha256: SOURCE_SHA256,
        architecture: "arm64",
    },
    "darwin-x64": {
        archive: "b5907.tar.gz",
        member: "build/bin/whisper-cli",
        sha256: SOURCE_SHA256,
        architecture: "x86_64",
    },
    // The macOS release ships one universal app, so its bundled whisper-cli must be a fat
    // binary. CMake builds a universal Mach-O directly when given both architectures.
    "darwin-universal": {
        archive: "b5907.tar.gz",
        member: "build/bin/whisper-cli",
        sha256: SOURCE_SHA256,
        architecture: "arm64;x86_64",
    },
    "linux-x64": {
        archive: "whisper-bin-ubuntu-x64.tar.gz",
        member: "whisper-cli",
        sha256: "a6199027fe5b4239c84171d2bca4c0ff44ec86a515494d5a39b237b212d429bd",
    },
    // No prebuilt Linux arm64 release: build from the same pinned source on the native runner.
    "linux-arm64": {
        archive: "b5907.tar.gz",
        member: "build/bin/whisper-cli",
        sha256: SOURCE_SHA256,
        architecture: "aarch64",
        platform: "linux",
    },
} as const;

type Target = keyof typeof TARGETS;

function sha256(bytes: Uint8Array): string {
    return createHash("sha256").update(bytes).digest("hex");
}

/// Resolve `segments` under `root`, refusing any path that escapes it (traversal, absolute
/// member names). This is a purely lexical check; symlinked members are rejected separately by
/// the tar filter below, and every path we actually read is confirmed with `resolveWithinReal`.
export function resolveWithin(root: string, ...segments: string[]): string {
    const base = path.resolve(root);
    const target = path.resolve(base, ...segments);
    const relative = path.relative(base, target);
    if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
        throw new Error(`Refusing to use a path outside the download directory: ${segments.join("/")}`);
    }
    return target;
}

/// Lexical containment plus a symlink-safe check: both the base and the target are resolved to
/// their real paths, so a symlinked parent (or a symlinked file) that points outside `root` is
/// refused even when the lexical path looks contained. Use this before any real file access.
export async function resolveWithinReal(root: string, ...segments: string[]): Promise<string> {
    const target = resolveWithin(root, ...segments);
    const realBase = await realpath(path.resolve(root));
    const realTarget = await realpath(target);
    const relative = path.relative(realBase, realTarget);
    if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
        throw new Error(`Refusing to use a path outside the download directory: ${segments.join("/")}`);
    }
    return realTarget;
}

/// Tar entry filter for the pinned source release: restrict to the release root subtree and
/// refuse symlink/hardlink members entirely. A symlinked file or a hardlink with an
/// attacker-controlled `linkpath` (absolute or `../`) is written by tar to a path that can
/// escape `cwd`, so the later realpath check on the path we read would not stop it. Export for
/// negative-path testing.
export function sourceArchiveFilter(sourceRoot: string): (entry: string, stat?: { type?: string }) => boolean {
    return (entry: string, stat?: { type?: string }): boolean => {
        if (stat?.type === "SymbolicLink" || stat?.type === "Link") return false;
        const normalized = entry.replace(/^\.\//, "");
        // Refuse any member carrying a parent-traversal segment, even if it lexically starts
        // with the release root (e.g. `whisper.cpp-b5907/../escape`).
        if (normalized.split("/").includes("..")) return false;
        return normalized === sourceRoot.replace(/\/$/, "") || normalized.startsWith(sourceRoot);
    };
}

export async function fetchWhisper(target: Target, destination: string): Promise<void> {
    // Validate at runtime too: exported helpers and CLI arguments must not index inherited Object keys
    // or turn a URL / shell-looking argument into an archive or member selection.
    if (!Object.hasOwn(TARGETS, target)) throw new Error(`Unsupported Whisper target: ${String(target)}`);
    const artifact = TARGETS[target];
    // The project does not publish a macOS CLI archive. Build its CLI from the same pinned source release.
    const response = await fetch("architecture" in artifact ? SOURCE_URL : `${ROOT}/${RELEASE}/${artifact.archive}`);
    if (!response.ok) throw new Error(`Whisper binary download failed (${response.status})`);
    const declaredBytes = Number(response.headers.get("content-length"));
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_ARCHIVE_BYTES) {
        throw new Error("Whisper binary download exceeds the 128 MiB limit");
    }
    // Capture the network bytes exactly once into a local const. The value written to disk and the
    // value hashed are then the same binding, so the integrity check cannot be defeated by a
    // different (or later-reassigned) buffer reaching the filesystem. The download is rejected
    // unless its size and SHA-256 match the pinned manifest before anything is written.
    const expectedSha256: string = artifact.sha256;
    const downloaded = Buffer.from(await response.arrayBuffer());
    if (downloaded.length === 0) throw new Error("Whisper binary download was empty");
    if (downloaded.length > MAX_ARCHIVE_BYTES) throw new Error("Whisper binary download exceeds the 128 MiB limit");
    if (sha256(downloaded) !== expectedSha256) throw new Error("Whisper binary SHA-256 mismatch");

    const temporary = await mkdtemp(path.join(path.dirname(destination), ".whisper-fetch-"));
    try {
        const archivePath = path.join(temporary, artifact.archive);
        // The bytes written here are the exact buffer that was bound to `downloaded` and verified
        // against the pinned SHA-256 above, and the length is bounded below MAX_ARCHIVE_BYTES. The
        // destination is a private 0o600 temp dir; URL, archive and member are allowlisted and all
        // extracted paths are contained. Taint from the network response is therefore neutralized
        // by the integrity check before any filesystem write.
        await writeFile(archivePath, downloaded, { mode: 0o600 });

        if (artifact.archive.endsWith(".zip")) {
            execFileSync("unzip", ["-q", archivePath, artifact.member, "-d", temporary], { stdio: "inherit" });
        } else if ("architecture" in artifact) {
            // Extract only the pinned source subtree. `tar.x` without a filter writes every
            // member of the archive (including `../` and symlink entries) into `temporary`,
            // and we then run CMake on that tree; filter on the release root and verify the
            // resolved source path stays inside the temp dir.
            const sourceRoot = `whisper.cpp-${RELEASE}/`;
            await tar.x({ file: archivePath, cwd: temporary, strict: true, filter: sourceArchiveFilter(sourceRoot) });
            const source = await resolveWithinReal(temporary, `whisper.cpp-${RELEASE}`);
            execFileSync(
                "cmake",
                [
                    "-S",
                    source,
                    "-B",
                    path.join(temporary, "build"),
                    "-DCMAKE_BUILD_TYPE=Release",
                    // macOS needs explicit OSX architectures (and both for a universal binary);
                    // on Linux the native runner already targets the right arch.
                    ...("platform" in artifact && artifact.platform === "linux"
                        ? []
                        : [`-DCMAKE_OSX_ARCHITECTURES=${artifact.architecture}`]),
                    "-DWHISPER_BUILD_TESTS=OFF",
                    "-DWHISPER_BUILD_EXAMPLES=ON",
                    "-DWHISPER_BUILD_SERVER=OFF",
                ],
                { stdio: "inherit" },
            );
            execFileSync(
                "cmake",
                ["--build", path.join(temporary, "build"), "--target", "whisper-cli", "--config", "Release"],
                {
                    stdio: "inherit",
                },
            );
        } else {
            await tar.x({ file: archivePath, cwd: temporary, strict: true }, [artifact.member]);
        }
        const binary = await readFile(await resolveWithinReal(temporary, artifact.member));
        await writeFile(`${destination}.tmp`, binary, { flag: "wx", mode: 0o600 });
        if (target !== "win-x64" && target !== "win-arm64") await chmod(`${destination}.tmp`, 0o755);
        await rename(`${destination}.tmp`, destination);
    } finally {
        await rm(temporary, { recursive: true, force: true });
        await rm(`${destination}.tmp`, { force: true });
    }
}

async function main(): Promise<void> {
    const target = process.argv[2] as Target | undefined;
    if (!target || !Object.hasOwn(TARGETS, target)) {
        throw new Error(`Usage: fetch-whisper.ts <${Object.keys(TARGETS).join("|")}>`);
    }
    const destination = path.join(
        import.meta.dirname,
        "..",
        "whisper",
        target === "win-x64" || target === "win-arm64" ? "whisper-cli.exe" : "whisper-cli",
    );
    await mkdir(path.dirname(destination), { recursive: true });
    await fetchWhisper(target, destination);
}

if (process.argv[1] === import.meta.filename) {
    main().catch((error: unknown) => {
        console.error(error);
        process.exitCode = 1;
    });
}
