/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { promises as fs } from "node:fs";
import path from "node:path";

export const MEDIA_CACHE_LIMIT_BYTES = 512 * 1024 * 1024;
export const LARGE_MEDIA_CONFIRM_BYTES = 10 * 1024 * 1024;
export const MEDIA_THUMBNAIL_MAX_PX = 640;
export const EGRESS_POLL_INTERVAL_MS = 15 * 60 * 1000;

export type EgressMode = "normal" | "warning" | "strict";

export interface EgressStatus {
    used?: number;
    limit?: number;
    percentage?: number;
}

export interface PersistedEgressState {
    mode: EgressMode;
    status?: EgressStatus;
}

export function egressPercentage(status: EgressStatus): number | undefined {
    if (Number.isFinite(status.percentage)) return Math.min(100, Math.max(0, Number(status.percentage)));
    if (Number.isFinite(status.used) && Number.isFinite(status.limit) && Number(status.limit) > 0) {
        return Math.min(100, Math.max(0, (Number(status.used) / Number(status.limit)) * 100));
    }
    return undefined;
}

export function dataSaverModeForEgress(status: EgressStatus): EgressMode | undefined {
    const percentage = egressPercentage(status);
    if (percentage === undefined) return undefined;
    if (percentage >= 85) return "strict";
    if (percentage >= 70) return "warning";
    return "normal";
}

export function nextEgressState(
    polled: EgressStatus | undefined,
    previous: PersistedEgressState | undefined,
): PersistedEgressState {
    if (polled) {
        const mode = dataSaverModeForEgress(polled);
        if (mode) {
            return { mode, status: polled };
        }
    }
    if (previous && (previous.mode === "normal" || previous.mode === "warning" || previous.mode === "strict")) {
        return previous;
    }
    return { mode: "normal", status: previous?.status };
}

export function isLargeMedia(contentLength: string | number | null | undefined): boolean {
    const size = typeof contentLength === "number" ? contentLength : Number(contentLength);
    return Number.isFinite(size) && size > LARGE_MEDIA_CONFIRM_BYTES;
}

export async function pollEgressStatus(
    baseUrl: string,
    fetchImpl: typeof fetch = fetch,
): Promise<EgressStatus | undefined> {
    try {
        const url = new URL("/_s2/egress-status", baseUrl);
        if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
        const response = await fetchImpl(url, { cache: "no-store", redirect: "error" });
        if (!response.ok || response.redirected) return undefined;
        if (response.url) {
            const responseUrl = new URL(response.url);
            if (responseUrl.origin !== url.origin) return undefined;
        }
        const contentType = response.headers?.get?.("content-type");
        const mediaType = contentType?.split(";")[0]?.trim().toLowerCase();
        if (mediaType !== "application/json") return undefined;
        const value: unknown = await response.json();
        if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
        const record = value as Record<string, unknown>;
        const status: EgressStatus = {};
        for (const key of ["used", "limit", "percentage"] as const) {
            if (typeof record[key] === "number" && Number.isFinite(record[key])) status[key] = record[key];
            else if (record[key] !== undefined) return undefined;
        }
        return egressPercentage(status) === undefined ? undefined : status;
    } catch {
        return undefined;
    }
}

interface CacheEntry {
    path: string;
    size: number;
    touched: number;
}

export function validateManifestEntryPath(entryPath: unknown): string | undefined {
    if (typeof entryPath !== "string" || entryPath.length === 0) return undefined;
    if (entryPath.includes("\0") || entryPath.includes("\\")) return undefined;
    if (path.posix.isAbsolute(entryPath) || /^[a-zA-Z]:/.test(entryPath)) return undefined;
    const segments = entryPath.split("/");
    if (segments.length < 2 || segments[0] !== "MediaCache") return undefined;
    for (const seg of segments) {
        if (seg.length === 0 || seg === "." || seg === "..") return undefined;
    }
    return segments.join("/");
}

export class MediaCache {
    private readonly filePath: string;
    private readonly manifestPath: string;
    private readonly entries = new Map<string, CacheEntry>();
    private nextSeq = 0;
    private lastTouched = 0;

    private touchTime(): number {
        this.lastTouched = Math.max(Date.now(), this.lastTouched + 1);
        return this.lastTouched;
    }

    public constructor(
        private readonly root: string,
        private readonly limitBytes: number = MEDIA_CACHE_LIMIT_BYTES,
    ) {
        this.filePath = path.join(root, "MediaCache");
        this.manifestPath = path.join(this.filePath, "manifest.json");
    }

    private async resolveSafePath(entryPath: unknown): Promise<string | undefined> {
        const validated = validateManifestEntryPath(entryPath);
        if (!validated) return undefined;

        const cacheRoot = path.resolve(this.filePath);
        const candidate = path.resolve(this.root, ...validated.split("/"));
        if (candidate === cacheRoot || !candidate.startsWith(cacheRoot + path.sep)) {
            return undefined;
        }

        try {
            const stat = await fs.lstat(candidate);
            if (stat.isSymbolicLink() || !stat.isFile()) {
                return undefined;
            }
            const [realRoot, realCandidate] = await Promise.all([fs.realpath(cacheRoot), fs.realpath(candidate)]);
            if (realCandidate === realRoot || !realCandidate.startsWith(realRoot + path.sep)) {
                return undefined;
            }
            return candidate;
        } catch {
            return undefined;
        }
    }

    private async persistManifest(): Promise<void> {
        await fs.mkdir(this.filePath, { recursive: true });
        const tmpPath = path.join(this.filePath, `.manifest.${process.pid}.${this.nextSeq++}.tmp`);
        await fs.writeFile(tmpPath, JSON.stringify(Object.fromEntries(this.entries)));
        await fs.rename(tmpPath, this.manifestPath);
    }

    public async init(): Promise<void> {
        await fs.mkdir(this.filePath, { recursive: true });
        let raw: string;
        try {
            raw = await fs.readFile(this.manifestPath, "utf8");
        } catch {
            this.entries.clear();
            await this.persistManifest();
            return;
        }

        let parsed: unknown;
        try {
            parsed = JSON.parse(raw);
        } catch {
            this.entries.clear();
            await this.persistManifest();
            return;
        }

        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            this.entries.clear();
            await this.persistManifest();
            return;
        }

        this.entries.clear();
        let dirty = false;
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
            if (!value || typeof value !== "object" || Array.isArray(value)) {
                dirty = true;
                continue;
            }
            const candidate = value as Record<string, unknown>;
            if (
                typeof candidate.size !== "number" ||
                !Number.isSafeInteger(candidate.size) ||
                candidate.size < 0 ||
                typeof candidate.touched !== "number" ||
                !Number.isFinite(candidate.touched)
            ) {
                dirty = true;
                continue;
            }
            const validatedPath = validateManifestEntryPath(candidate.path);
            const safePath = validatedPath ? await this.resolveSafePath(validatedPath) : undefined;
            if (!validatedPath || !safePath) {
                dirty = true;
                continue;
            }
            this.entries.set(key, {
                path: validatedPath,
                size: candidate.size,
                touched: candidate.touched,
            });
        }

        if (dirty) {
            await this.persistManifest();
        }
        await this.evict();
    }

    public async get(key: string): Promise<Buffer | undefined> {
        const entry = this.entries.get(key);
        if (!entry) return undefined;
        const safePath = await this.resolveSafePath(entry.path);
        if (!safePath) {
            this.entries.delete(key);
            await this.persistManifest();
            return undefined;
        }
        try {
            const data = await fs.readFile(safePath);
            entry.touched = this.touchTime();
            return data;
        } catch {
            this.entries.delete(key);
            await this.persistManifest();
            return undefined;
        }
    }

    public async put(key: string, file: Buffer, size: number): Promise<string> {
        if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) {
            throw new TypeError("Invalid cache entry size");
        }
        await fs.mkdir(this.filePath, { recursive: true });
        const safeBase =
            key
                .replace(/[^a-zA-Z0-9_.-]/g, "_")
                .replace(/^\.+/, "_")
                .slice(0, 80) || "entry";
        const name = `${safeBase}-${Date.now()}-${this.nextSeq++}`;
        const destination = path.join(this.filePath, name);
        await fs.writeFile(destination, file);

        const relative = path.posix.join("MediaCache", name);
        const previous = this.entries.get(key);
        if (previous && previous.path !== relative) {
            const prevSafePath = await this.resolveSafePath(previous.path);
            if (prevSafePath) {
                await fs.rm(prevSafePath, { force: true });
            }
        }

        this.entries.set(key, { path: relative, size, touched: this.touchTime() });
        await this.evict();
        return destination;
    }

    public async evict(): Promise<void> {
        let total = 0;
        for (const entry of this.entries.values()) total += entry.size;
        if (total > this.limitBytes) {
            const ordered = [...this.entries.entries()].sort((a, b) => a[1].touched - b[1].touched);
            for (const [key, entry] of ordered) {
                if (total <= this.limitBytes) break;
                this.entries.delete(key);
                total -= entry.size;
                const safePath = await this.resolveSafePath(entry.path);
                if (safePath) {
                    await fs.rm(safePath, { force: true });
                }
            }
        }
        await this.persistManifest();
    }
}
