/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";
import { VaultApiClient } from "./VaultApiClient";

const doc = JSON.stringify({
    id: "doc-1",
    title: "Brief",
    collection: "Strategy",
    tags: [],
    kind: "note",
    summary: "Summary",
    body: "Body",
    owner: "Maya",
    updatedAt: "2026-12-06",
    version: 1,
    textNative: true,
    sizeBytes: 4,
});
const response = (body: string, status = 200): Response => new Response(body, { status });

describe("VaultApiClient", () => {
    it.each([undefined, "", "   ", () => undefined, async () => undefined, () => "   "])(
        "rejects requests without an access token before fetching",
        async (accessToken) => {
            const fetcher = vi.fn();
            const client = new VaultApiClient({ fetcher, accessToken });
            await expect(client.listDocuments()).rejects.toThrow(/sign in/i);
            expect(fetcher).not.toHaveBeenCalled();
        },
    );
    it.each([
        [401, /sign in/i],
        [403, /permission/i],
        [413, /too large/i],
        [500, /temporarily unavailable/i],
        [503, /temporarily unavailable/i],
    ])("normalizes HTTP %s failures", async (status, message) => {
        const client = new VaultApiClient({
            fetcher: vi.fn().mockResolvedValue(response("{}", Number(status))),
            accessToken: "token",
        });
        await expect(client.listDocuments()).rejects.toThrow(message);
    });
    it("normalizes network failures", async () => {
        const client = new VaultApiClient({
            fetcher: vi.fn().mockRejectedValue(new TypeError("secret network detail")),
            accessToken: "token",
        });
        await expect(client.listDocuments()).rejects.toThrow(/check your connection/i);
    });
    it("accepts an empty document list", async () => {
        const client = new VaultApiClient({
            fetcher: vi.fn().mockResolvedValue(response('{"documents":[]}')),
            accessToken: "token",
        });
        await expect(client.listDocuments()).resolves.toEqual([]);
    });
    it.each(["null", "{}", '{"documents":[{}]}', "not-json"])("rejects malformed list payload %s", async (body) => {
        const client = new VaultApiClient({ fetcher: vi.fn().mockResolvedValue(response(body)), accessToken: "token" });
        await expect(client.listDocuments()).rejects.toThrow();
    });
    it("posts typed search requests and validates their answer", async () => {
        const fetcher = vi.fn().mockResolvedValue(
            response(
                JSON.stringify({
                    answer: "Use the approved brief.",
                    citations: [{ id: "doc-1", title: "Brief", excerpt: "Approved" }],
                }),
            ),
        );
        const client = new VaultApiClient({ fetcher, accessToken: "token" });
        await expect(client.askDocuments("launch plan")).resolves.toMatchObject({ answer: "Use the approved brief." });
        expect(fetcher).toHaveBeenCalledWith(
            "/api/files-memory/search",
            expect.objectContaining({ method: "POST", body: JSON.stringify({ query: "launch plan" }) }),
        );
    });
    it.each(["null", "{}", '{"answer":"ok","citations":[{}]}', "not-json"])(
        "rejects malformed search payload %s",
        async (body) => {
            const client = new VaultApiClient({
                fetcher: vi.fn().mockResolvedValue(response(body)),
                accessToken: "token",
            });
            await expect(client.askDocuments("launch")).rejects.toThrow();
        },
    );
    it("normalizes search HTTP and network failures", async () => {
        const unavailable = new VaultApiClient({
            fetcher: vi.fn().mockResolvedValue(response("{}", 503)),
            accessToken: "token",
        });
        await expect(unavailable.askDocuments("launch")).rejects.toThrow(/temporarily unavailable/i);
        const offline = new VaultApiClient({
            fetcher: vi.fn().mockRejectedValue(new TypeError("offline")),
            accessToken: "token",
        });
        await expect(offline.askDocuments("launch")).rejects.toThrow(/check your connection/i);
    });
    it.each([
        [401, "Sign in again to access Files & Memory."],
        [403, "You do not have permission to access this document."],
        [413, "This file is too large to upload."],
        [500, "Files & Memory is temporarily unavailable. Please retry."],
        [503, "Files & Memory is temporarily unavailable. Please retry."],
    ])("normalizes upload HTTP %s failures", async (status, message) => {
        const client = new VaultApiClient({
            fetcher: vi.fn().mockResolvedValue(response("{}", Number(status))),
            accessToken: "token",
        });
        await expect(client.uploadDocument(new File(["body"], "brief.txt"))).rejects.toMatchObject({
            message,
            status: Number(status),
        });
    });
    it("normalizes upload network failures", async () => {
        const client = new VaultApiClient({
            fetcher: vi.fn().mockRejectedValue(new TypeError("secret network detail")),
            accessToken: "token",
        });
        await expect(client.uploadDocument(new File(["body"], "brief.txt"))).rejects.toMatchObject({
            message: "Files & Memory could not connect. Check your connection and retry.",
            status: undefined,
        });
    });
    it("normalizes upload parse failures", async () => {
        const client = new VaultApiClient({
            fetcher: vi.fn().mockResolvedValue(response("not-json")),
            accessToken: "token",
        });
        await expect(client.uploadDocument(new File(["body"], "brief.txt"))).rejects.toMatchObject({
            message: "Files & Memory returned an unreadable response.",
            status: undefined,
        });
    });
    it("serializes local Medium intake metadata with the upload", async () => {
        const fetcher = vi.fn().mockResolvedValue(response(doc));
        const client = new VaultApiClient({ fetcher, accessToken: "token" });
        const intake = {
            text: "Receipt total: $42",
            tags: ["receipt"],
            pipeline: ["PDFium", "PP-DocLayoutV3", "<=4B VLM", "gliner_small"] as const,
        };
        const file = new File(["pdf"], "receipt.pdf", { type: "application/pdf" });

        await client.uploadDocument(file, intake);

        const [url, init] = fetcher.mock.calls[0];
        const form = init.body as FormData;
        expect(url).toBe("/api/files-memory/documents");
        expect(init.method).toBe("POST");
        expect(form).toBeInstanceOf(FormData);
        expect(form.get("file")).toBe(file);
        expect(JSON.parse(form.get("intake") as string)).toEqual(intake);
        expect(new Headers(init.headers).get("Authorization")).toBe("Bearer token");
        expect(new Headers(init.headers).has("Content-Type")).toBe(false);
    });
    it("uses typed preview, upload, patch and delete endpoints", async () => {
        const fetcher = vi
            .fn()
            .mockResolvedValueOnce(response(doc))
            .mockResolvedValueOnce(response(doc))
            .mockResolvedValueOnce(response(doc))
            .mockResolvedValueOnce(new Response(null, { status: 204 }));
        const client = new VaultApiClient({ fetcher, accessToken: "token" });
        await expect(client.previewDocument("doc/1")).resolves.toMatchObject({ id: "doc-1" });
        await client.uploadDocument(new File(["body"], "brief.txt", { type: "text/plain" }));
        await client.markOutdated("doc-1", true);
        await client.deleteDocument("doc-1");
        expect(fetcher.mock.calls.map((call) => call[0])).toEqual([
            "/api/files-memory/documents/doc%2F1",
            "/api/files-memory/documents",
            "/api/files-memory/documents/doc-1",
            "/api/files-memory/documents/doc-1",
        ]);
        expect(new Headers(fetcher.mock.calls[0][1].headers).get("Authorization")).toBe("Bearer token");
    });
});
