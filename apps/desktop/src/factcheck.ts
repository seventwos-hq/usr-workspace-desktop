/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { createHash } from "node:crypto";
import { request } from "node:https";
import { isIP } from "node:net";
import type { IncomingMessage } from "node:http";

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const TOTAL_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;
const USER_AGENT = "Seventwos-Desktop-FactCheck/1.0 (+https://seventwos.com)";
const ALLOWED_HOSTS = [
    "sec.gov", "www.sec.gov", "data.sec.gov", "www.federalreserve.gov", "www.bls.gov",
    "www.bankofengland.co.uk", "www.boj.or.jp", "www.jpx.co.jp", "api.sgx.com", "www1.hkexnews.hk",
    "www.cninfo.com.cn", "feeds.bloomberg.com", "www.youtube.com", "www.channelnewsasia.com",
    "feeds.skynews.com", "www.cnbc.com", "feeds.finance.yahoo.com", "www.prnewswire.com",
] as const;
export const ALLOWED_FACTCHECK_HOSTS: readonly string[] = Object.freeze([...ALLOWED_HOSTS]);
const allowedHostSet: ReadonlySet<string> = new Set(ALLOWED_FACTCHECK_HOSTS);
export function getAllowedFactCheckHosts(): readonly string[] { return ALLOWED_FACTCHECK_HOSTS; }

export interface FactCheckItem {
    upstream_id: string;
    canonical_url: string;
    canonical_title: string;
    raw_excerpt_sha256: string;
}
interface FactCheckIdentity { upstream_id: string; canonical_url: string; }
interface FactCheckComputed extends FactCheckIdentity { canonical_title: string; raw_excerpt_sha256: string; }
export type FactCheckVerdict =
    | ({ verdict: "VERIFIED_LOCAL" } & FactCheckComputed)
    | ({ verdict: "MISMATCH" } & FactCheckComputed)
    | ({ verdict: "UNTRUSTED_DOMAIN" } & FactCheckIdentity)
    | ({ verdict: "UNREACHABLE_LOCALLY" } & FactCheckIdentity);

export function normalizeFactCheckText(text: string): string { return text.replace(/\s+/g, " ").trim(); }
export function rawExcerptSha256(text: string): string {
    return createHash("sha256").update(normalizeFactCheckText(text), "utf8").digest("hex");
}

function isBlockedIpLiteral(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (isIP(host) === 4) {
        const parts = host.split(".").map(Number);
        return parts[0] === 0 || parts[0] === 10 || parts[0] === 127 ||
            (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
            (parts[0] === 192 && parts[1] === 168) || (parts[0] === 169 && parts[1] === 254) || parts[0] >= 224;
    }
    if (isIP(host) === 6) {
        if (host === "::" || host === "::1" || /^fe[89ab]/.test(host) || /^f[cd]/.test(host) || host.startsWith("ff")) return true;
        const mapped = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
        return mapped ? isBlockedIpLiteral(mapped[1]) : false;
    }
    return /^(?:0x[0-9a-f]+|[0-9]+)(?:\.(?:0x[0-9a-f]+|[0-9]+))*\.?$/i.test(host);
}

export function trustedFactCheckUrl(value: string): URL | null {
    try {
        const url = new URL(value);
        if (url.protocol !== "https:" || url.username !== "" || url.password !== "" ||
            !allowedHostSet.has(url.hostname.toLowerCase()) || isBlockedIpLiteral(url.hostname)) return null;
        return url;
    } catch { return null; }
}

export function validateFactCheckItem(raw: unknown): FactCheckItem | null {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    if (Object.keys(raw).sort().join(",") !== "canonical_title,canonical_url,raw_excerpt_sha256,upstream_id") return null;
    const item = raw as Record<string, unknown>;
    if (typeof item.upstream_id !== "string" || typeof item.canonical_url !== "string" ||
        typeof item.canonical_title !== "string" || typeof item.raw_excerpt_sha256 !== "string" ||
        item.upstream_id.length === 0 || item.upstream_id.length > 2048 || item.canonical_url.length > 2048 ||
        item.canonical_title.length === 0 || item.canonical_title.length > 100_000 ||
        !/^[a-f0-9]{64}$/.test(item.raw_excerpt_sha256)) return null;
    return {
        upstream_id: item.upstream_id,
        canonical_url: item.canonical_url,
        canonical_title: item.canonical_title,
        raw_excerpt_sha256: item.raw_excerpt_sha256,
    };
}

interface SourceRecord {
    upstream_id?: unknown; id?: unknown; canonical_url?: unknown; url?: unknown;
    canonical_title?: unknown; title?: unknown; raw_excerpt?: unknown; excerpt?: unknown;
}
function findRecord(value: unknown, item: FactCheckItem): SourceRecord | null {
    if (Array.isArray(value)) {
        for (const entry of value) { const found = findRecord(entry, item); if (found) return found; }
    } else if (value && typeof value === "object") {
        const record = value as SourceRecord;
        const id = record.upstream_id ?? record.id;
        const url = record.canonical_url ?? record.url;
        if (id === item.upstream_id || (typeof url === "string" && url === item.canonical_url)) return record;
        for (const entry of Object.values(value)) { const found = findRecord(entry, item); if (found) return found; }
    }
    return null;
}

function readBody(response: IncomingMessage): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer | string) => {
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += bytes.length;
            if (size > MAX_BODY_BYTES) { response.destroy(new Error("Fact-check response exceeds 2 MiB")); return; }
            chunks.push(bytes);
        });
        response.once("end", () => resolve(Buffer.concat(chunks)));
        response.once("error", reject);
    });
}

function fetchOnce(url: URL, signal: AbortSignal): Promise<{ response: IncomingMessage; body: Buffer }> {
    return new Promise((resolve, reject) => {
        const req = request(url, {
            method: "GET", agent: false, rejectUnauthorized: true, signal,
            headers: { "User-Agent": USER_AGENT, "Accept-Encoding": "identity" },
        }, (response) => {
            const status = response.statusCode ?? 0;
            if (status >= 300 && status < 400) {
                response.resume();
                resolve({ response, body: Buffer.alloc(0) });
                return;
            }
            readBody(response).then((body) => resolve({ response, body }), reject);
        });
        req.once("error", reject);
        req.end();
    });
}

async function fetchPrimarySource(initialUrl: URL): Promise<string> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error("Fact-check timed out")), TOTAL_TIMEOUT_MS);
    try {
        let url = initialUrl;
        for (let redirects = 0; ; redirects++) {
            const { response, body } = await fetchOnce(url, controller.signal);
            const status = response.statusCode ?? 0;
            if (status >= 300 && status < 400) {
                if (redirects >= MAX_REDIRECTS || !response.headers.location) throw new Error("Invalid redirect");
                const target = trustedFactCheckUrl(new URL(response.headers.location, url).href);
                if (!target) throw new Error("Untrusted redirect");
                url = target;
                continue;
            }
            if (status < 200 || status >= 300) throw new Error("Primary source returned an error");
            const text = body.toString("utf8");
            if (/<!DOCTYPE[^>]*\[|<!ENTITY/i.test(text)) throw new Error("DTD content is not accepted");
            return text;
        }
    } finally { clearTimeout(timeout); }
}

function decodeEntities(text: string): string {
    return text.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
}
function locateHtmlItem(body: string, item: FactCheckItem): { title: string; excerpt: string } | null {
    if (!body.includes(item.upstream_id) && !body.includes(item.canonical_url)) return null;
    const titleMatch = body.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) ?? body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (!titleMatch) return null;
    const text = decodeEntities(body.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, " "));
    return { title: decodeEntities(titleMatch[1].replace(/<[^>]+>/g, " ")), excerpt: text };
}

export async function verifyFactCheckItem(raw: unknown): Promise<FactCheckVerdict> {
    const item = validateFactCheckItem(raw);
    if (!item) throw new TypeError("Invalid fact-check item");
    const url = trustedFactCheckUrl(item.canonical_url);
    if (!url) return { verdict: "UNTRUSTED_DOMAIN", upstream_id: item.upstream_id, canonical_url: item.canonical_url };
    try {
        const body = await fetchPrimarySource(url);
        let parsed: unknown = null;
        try { parsed = JSON.parse(body); } catch { /* HTML source */ }
        const record = parsed ? findRecord(parsed, item) : null;
        const htmlSource = record ? null : locateHtmlItem(body, item);
        const title = record ? (record.canonical_title ?? record.title) : htmlSource?.title;
        const excerpt = record ? (record.raw_excerpt ?? record.excerpt) : htmlSource?.excerpt;
        if (typeof title !== "string" || typeof excerpt !== "string") {
            return { verdict: "UNREACHABLE_LOCALLY", upstream_id: item.upstream_id, canonical_url: item.canonical_url };
        }
        const canonicalTitle = normalizeFactCheckText(title);
        const digest = rawExcerptSha256(excerpt);
        const matches = canonicalTitle === normalizeFactCheckText(item.canonical_title) && digest === item.raw_excerpt_sha256;
        return { verdict: matches ? "VERIFIED_LOCAL" : "MISMATCH", upstream_id: item.upstream_id,
            canonical_url: item.canonical_url, canonical_title: canonicalTitle, raw_excerpt_sha256: digest };
    } catch {
        return { verdict: "UNREACHABLE_LOCALLY", upstream_id: item.upstream_id, canonical_url: item.canonical_url };
    }
}
