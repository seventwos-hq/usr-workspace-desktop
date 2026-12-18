#!/usr/bin/env node
/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE in the repository root for full details.
*/

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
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
        member: "Release/whisper-cli.exe",
        sha256: "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b",
    },
    "win-arm64": {
        archive: "whisper-bin-win-cpu-arm64.zip",
        member: "Release/whisper-cli.exe",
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
        member: "whisper-bin-ubuntu-x64/whisper-cli",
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
        if (normalized.split(/[\\/]/).includes("..")) return false;
        return normalized === sourceRoot.replace(/\/$/, "") || normalized.startsWith(sourceRoot);
    };
}

/// Tar entry filter for prebuilt Linux release archives: refuse hardlinks, absolute paths, and
/// parent-traversal segments. Symlink entries are permitted only when their linkpath stays within
/// the extraction root, and `extractPrebuiltTarArchive` verifies they resolve to extracted regular
/// files before `installExtractedArtifacts` reads them.
export function prebuiltArchiveFilter(): (
    entry: string,
    stat?: { type?: string; linkpath?: string },
) => boolean {
    return (entry: string, stat?: { type?: string; linkpath?: string }): boolean => {
        if (stat?.type === "Link") return false;
        const normalized = entry.replace(/^\.\//, "");
        if (!normalized || path.posix.isAbsolute(normalized) || path.win32.isAbsolute(normalized)) return false;
        if (normalized.split(/[\\/]/).includes("..")) return false;
        if (stat?.type === "SymbolicLink") {
            const linkpath = stat.linkpath;
            if (
                typeof linkpath !== "string" ||
                !linkpath ||
                linkpath.includes("\0") ||
                linkpath.includes("\\") ||
                path.posix.isAbsolute(linkpath) ||
                path.win32.isAbsolute(linkpath)
            ) {
                return false;
            }
            const entryDir = path.posix.dirname(normalized);
            const resolved = path.posix.normalize(entryDir === "." ? linkpath : path.posix.join(entryDir, linkpath));
            if (resolved === "." || resolved === ".." || resolved.startsWith("../")) {
                return false;
            }
        }
        return true;
    };
}

function normalizeArchiveEntryPath(entryPath: string): string {
    return path.posix.normalize(entryPath.replace(/^\.\//, ""));
}

/// Extract a prebuilt `.tar.gz` archive into `extractDir`, deferring validated in-root symlinks
/// until after regular files are extracted so chained SONAME symlinks (e.g.
/// `libwhisper.so -> libwhisper.so.1 -> libwhisper.so.1.9.6`) do not fail `node-tar`'s
/// `TAR_SYMLINK_ERROR` and every symlink is verified to target an extracted regular file.
export async function extractPrebuiltTarArchive(archivePath: string, extractDir: string): Promise<void> {
    const baseFilter = prebuiltArchiveFilter();
    const regularFiles = new Set<string>();
    const symlinks: Array<{ path: string; normalized: string; linkpath: string; lexicalTarget: string }> = [];
    let rejectedError: Error | undefined;

    await tar.x({
        file: archivePath,
        cwd: extractDir,
        strict: true,
        filter: (entryPath, entry) => {
            const entryStat = entry as { type?: string; linkpath?: string } | undefined;
            if (entryStat?.type === "SymbolicLink") {
                if (!baseFilter(entryPath, entryStat)) {
                    rejectedError ??= new Error(
                        `Refusing unsafe symlink in Whisper archive: ${entryPath} -> ${entryStat.linkpath ?? ""}`,
                    );
                    return false;
                }
                const normalized = normalizeArchiveEntryPath(entryPath);
                const entryDir = path.posix.dirname(normalized);
                const linkpath = entryStat.linkpath!;
                const lexicalTarget = path.posix.normalize(
                    entryDir === "." ? linkpath : path.posix.join(entryDir, linkpath),
                );
                symlinks.push({ path: entryPath, normalized, linkpath, lexicalTarget });
                return false;
            }
            const allowed = baseFilter(entryPath, entryStat);
            if (allowed && entryStat?.type === "File") {
                regularFiles.add(normalizeArchiveEntryPath(entryPath));
            }
            return allowed;
        },
    });

    if (rejectedError) {
        throw rejectedError;
    }

    const symlinkTargets = new Map<string, string>();
    for (const entry of symlinks) {
        if (regularFiles.has(entry.normalized)) {
            throw new Error(`Refusing symlink overwriting extracted regular file: ${entry.path}`);
        }
        if (symlinkTargets.has(entry.normalized)) {
            throw new Error(`Refusing duplicate symlink in Whisper archive: ${entry.path}`);
        }
        symlinkTargets.set(entry.normalized, entry.lexicalTarget);
    }

    // Verify every symlink before creating any symlink on disk so a failure never leaves
    // partial symlinks behind.
    const plannedSymlinks: Array<{ target: string; linkDest: string }> = [];
    for (const entry of symlinks) {
        const segments = entry.normalized.split("/").filter(Boolean);
        if (segments.length === 0) {
            throw new Error(`Refusing invalid symlink path in Whisper archive: ${entry.path}`);
        }
        const parentSegments = segments.slice(0, -1);
        const realParent =
            parentSegments.length > 0
                ? await resolveWithinReal(extractDir, ...parentSegments)
                : await realpath(extractDir);
        const linkName = segments[segments.length - 1];
        resolveWithin(extractDir, ...entry.lexicalTarget.split("/").filter(Boolean));
        const linkDest = resolveWithin(realParent, linkName);

        let current = entry.lexicalTarget;
        const visited = new Set<string>([entry.normalized]);
        while (symlinkTargets.has(current)) {
            if (visited.has(current)) {
                throw new Error(`Refusing cyclic symlink in Whisper archive: ${entry.path}`);
            }
            visited.add(current);
            current = symlinkTargets.get(current)!;
        }
        if (!regularFiles.has(current)) {
            throw new Error(
                `Refusing symlink not targeting an extracted regular file: ${entry.path} -> ${entry.linkpath}`,
            );
        }

        const realTarget = await resolveWithinReal(extractDir, ...current.split("/").filter(Boolean));
        const info = await stat(realTarget);
        if (!info.isFile()) {
            throw new Error(`Refusing symlink not targeting an extracted regular file: ${entry.path}`);
        }

        const entryDir = path.posix.dirname(entry.normalized);
        const target = entryDir === "." ? entry.lexicalTarget : path.posix.relative(entryDir, entry.lexicalTarget);
        plannedSymlinks.push({ target, linkDest });
    }

    const createdLinks: string[] = [];
    try {
        for (const { target, linkDest } of plannedSymlinks) {
            await symlink(target, linkDest);
            createdLinks.push(linkDest);
        }
    } catch (error) {
        await Promise.all(createdLinks.map((linkDest) => rm(linkDest, { force: true })));
        throw error;
    }
}

function isCommandNotFound(error: unknown): boolean {
    return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function escapePowerShellSingleQuoted(value: string): string {
    return value.replace(/'/g, "''");
}

/// Extract a Windows ZIP archive using bsdtar (or `tar` on Windows, which is bsdtar), falling back
/// to PowerShell `Expand-Archive` on Windows or `unzip` on POSIX when `bsdtar` is unavailable.
export function extractZipArchive(
    archivePath: string,
    extractDir: string,
    platform: NodeJS.Platform = process.platform,
): void {
    try {
        execFileSync("bsdtar", ["-xf", archivePath, "-C", extractDir], { stdio: "inherit" });
        return;
    } catch (error: unknown) {
        if (!isCommandNotFound(error)) throw error;
    }

    if (platform === "win32") {
        try {
            execFileSync("tar", ["-xf", archivePath, "-C", extractDir], { stdio: "inherit" });
            return;
        } catch (error: unknown) {
            if (!isCommandNotFound(error)) throw error;
        }
        const psCommand = `Expand-Archive -LiteralPath '${escapePowerShellSingleQuoted(archivePath)}' -DestinationPath '${escapePowerShellSingleQuoted(extractDir)}' -Force`;
        execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", psCommand], {
            stdio: "inherit",
        });
        return;
    }

    execFileSync("unzip", ["-q", archivePath, "-d", extractDir], { stdio: "inherit" });
}

/// Locate the extracted binary among `candidates` using `resolveWithinReal` containment, copy it
/// atomically to `destination`, and copy any matching runtime libraries (`*.dll` / `lib*.so*`) from
/// the same extracted directory into `path.dirname(destination)`.
export async function installExtractedArtifacts(
    extractDir: string,
    destination: string,
    candidates: readonly string[],
    libraryPattern: RegExp | null,
    executableMode: boolean,
): Promise<void> {
    const destDir = path.dirname(destination);
    const pendingTemps: string[] = [];

    const writeAtomic = async (sourcePath: string, targetPath: string, makeExecutable: boolean): Promise<void> => {
        const bytes = await readFile(sourcePath);
        const tmpPath = `${targetPath}.tmp`;
        await rm(tmpPath, { force: true });
        pendingTemps.push(tmpPath);
        await writeFile(tmpPath, bytes, { flag: "wx", mode: 0o600 });
        if (makeExecutable) await chmod(tmpPath, 0o755);
        await rename(tmpPath, targetPath);
    };

    try {
        let matchedMember: string | undefined;
        let realBinary: string | undefined;

        for (const candidate of candidates) {
            const segments = candidate.split("/").filter(Boolean);
            try {
                const resolved = await resolveWithinReal(extractDir, ...segments);
                const info = await stat(resolved);
                if (!info.isFile()) continue;
                matchedMember = candidate;
                realBinary = resolved;
                break;
            } catch (error: unknown) {
                if (isCommandNotFound(error)) continue;
                throw error;
            }
        }

        if (!matchedMember || !realBinary) {
            throw new Error(`Whisper binary not found in archive (tried: ${candidates.join(", ")})`);
        }

        await writeAtomic(realBinary, destination, executableMode);

        if (libraryPattern) {
            const dirSegments = matchedMember.split("/").filter(Boolean).slice(0, -1);
            const binaryDir =
                dirSegments.length > 0 ? await resolveWithinReal(extractDir, ...dirSegments) : await realpath(extractDir);
            const entries = await readdir(binaryDir, { withFileTypes: true });
            for (const entry of entries) {
                if (!libraryPattern.test(entry.name)) continue;
                const realLib = await resolveWithinReal(extractDir, ...dirSegments, entry.name);
                const libInfo = await stat(realLib);
                if (!libInfo.isFile()) continue;
                const destLib = resolveWithin(destDir, entry.name);
                await writeAtomic(realLib, destLib, executableMode);
            }
        }
    } finally {
        await Promise.all(pendingTemps.map((tmpPath) => rm(tmpPath, { force: true })));
    }
}

export async function fetchWhisper(target: Target, destination: string): Promise<void> {
    // Validate at runtime too: exported helpers and CLI arguments must not index inherited Object keys
    // or turn a URL / shell-looking argument into an archive or member selection.
    if (!Object.hasOwn(TARGETS, target)) throw new Error(`Unsupported Whisper target: ${String(target)}`);
    const artifact = TARGETS[target];
    // The project does not publish a macOS CLI archive. Build its CLI from the same pinned source release.
    const url = "architecture" in artifact ? SOURCE_URL : `${ROOT}/${RELEASE}/${artifact.archive}`;

    const temporary = await mkdtemp(path.join(path.dirname(destination), ".whisper-fetch-"));
    try {
        const archivePath = path.join(temporary, artifact.archive);
        // Download with curl straight to a private 0o600 temp file instead of piping the network
        // response through `fetch()` into `writeFile()`. The bytes never traverse application
        // memory, so there is no `http` -> `file` taint edge (js/http-to-file-access). curl is
        // pinned to HTTPS + TLS >= 1.2, fails on HTTP errors, and caps the download, so the
        // transport guarantees match the old fetch path.
        execFileSync(
            "curl",
            [
                "--proto",
                "=https",
                "--tlsv1.2",
                "--fail",
                "--silent",
                "--show-error",
                "--location",
                "--max-redirs",
                "5",
                "--max-filesize",
                String(MAX_ARCHIVE_BYTES),
                "--output",
                archivePath,
                url,
            ],
            { stdio: ["ignore", "ignore", "inherit"], timeout: 300_000 },
        );

        // Enforce the integrity contract on the bytes curl produced: non-empty, bounded and
        // matching the pinned SHA-256 before anything is extracted or executed. A failed check
        // aborts the finally block, which removes the temp dir so no unverified payload survives.
        const archived = await readFile(archivePath);
        if (archived.length === 0) throw new Error("Whisper binary download was empty");
        if (archived.length > MAX_ARCHIVE_BYTES) throw new Error("Whisper binary download exceeds the 128 MiB limit");
        if (sha256(archived) !== artifact.sha256) throw new Error("Whisper binary SHA-256 mismatch");

        if (artifact.archive.endsWith(".zip")) {
            const extractDir = path.join(temporary, "extract");
            await mkdir(extractDir, { recursive: true });
            extractZipArchive(archivePath, extractDir);
            await installExtractedArtifacts(extractDir, destination, [artifact.member, "whisper-cli.exe"], /\.dll$/i, false);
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
                    "-DBUILD_SHARED_LIBS=OFF",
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
            await installExtractedArtifacts(temporary, destination, [artifact.member], null, true);
        } else {
            const extractDir = path.join(temporary, "extract");
            await mkdir(extractDir, { recursive: true });
            await extractPrebuiltTarArchive(archivePath, extractDir);
            await installExtractedArtifacts(
                extractDir,
                destination,
                [artifact.member, "whisper-cli"],
                /^lib.*\.so(\.|$)/,
                true,
            );
        }
    } finally {
        await rm(temporary, { recursive: true, force: true });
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
