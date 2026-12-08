/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";
import {
    MockMemoryAdapter,
    MemoryStore,
    MAX_UPLOAD_FILE_BYTES,
    SMALL_LIMIT_BYTES,
    validateUpload,
} from "./MemoryAdapter";

describe("MemoryStore", () => {
    it("uploads text-native files and reports Small capacity", async () => {
        const store = new MemoryStore(new MockMemoryAdapter());
        await store.load();
        await store.upload(new File(["launch notes"], "launch.txt", { type: "text/plain" }));
        expect(store.documents).toHaveLength(4);
        expect(store.usedBytes).toBeGreaterThan(0);
    });
    it("gates scanned files to the Paid OCR add-on", () => {
        expect(validateUpload({ name: "receipt.png", type: "image/png", size: 12 }, 0)).toContain("Paid OCR");
    });
    it("preserves hard file limits ahead of the OCR gate", () => {
        const file = { name: "receipt.png", type: "image/png", size: 12 };
        expect(validateUpload({ ...file, size: MAX_UPLOAD_FILE_BYTES + 1 }, 0)).toContain("10 MB");
        expect(validateUpload(file, 100, 100)).toContain("capacity");
    });
    it("enforces the selected tier limit", () => {
        const mediumLimit = 1024 ** 4;
        expect(validateUpload({ name: "brief.txt", type: "text/plain", size: 2 }, SMALL_LIMIT_BYTES - 1)).toContain(
            "4 GB",
        );
        expect(
            validateUpload({ name: "brief.txt", type: "text/plain", size: 2 }, SMALL_LIMIT_BYTES - 1, mediumLimit),
        ).toBeUndefined();
    });
    it("rejects oversized medium intake images before the OCR gate", async () => {
        const file = new File(["oversized"], "oversized.png", { type: "image/png" });
        Object.defineProperty(file, "size", { value: MAX_UPLOAD_FILE_BYTES + 1 });

        await expect(
            new MockMemoryAdapter().uploadDocument(file, {
                text: "Extracted text",
                tags: [],
                pipeline: [],
            }),
        ).rejects.toThrow("10 MB or smaller");
    });
    it("rejects scanned PDFs without a text layer", async () => {
        const file = new File(["%PDF-1.7\nstream\n<image bytes>\nendstream"], "scan.pdf", { type: "application/pdf" });
        await expect(new MockMemoryAdapter().uploadDocument(file)).rejects.toThrow("Paid OCR add-on");
    });
    it("accepts PDFs when extracted text is provided", async () => {
        const file = new File(["%PDF-1.7\nstream\n<image bytes>\nendstream"], "brief.pdf", { type: "application/pdf" });
        await expect(new MockMemoryAdapter().uploadDocument(file, "Approved launch brief.")).resolves.toMatchObject({
            title: "brief",
            body: "Approved launch brief.",
        });
    });
    it("rejects NUL-byte binary payloads", async () => {
        const file = new File(["hidden\0payload"], "binary.txt", { type: "text/plain" });
        await expect(new MockMemoryAdapter().uploadDocument(file)).rejects.toThrow("Binary files cannot be uploaded");
    });
    it("preserves Medium intake text and ephemeral tags", async () => {
        const file = new File(["%PDF-1.7"], "receipt.pdf", { type: "application/pdf" });
        const intake = {
            text: "Receipt total: $42",
            tags: ["receipt", "finance"],
            pipeline: ["PDFium", "PP-DocLayoutV3", "<=4B VLM", "gliner_small"],
        };
        await expect(new MockMemoryAdapter().uploadDocument(file, intake)).resolves.toMatchObject({
            body: intake.text,
            tags: intake.tags,
            textNative: false,
        });
    });
    it("accepts OCR-gated images when Medium intake is present", async () => {
        const file = new File(["image bytes"], "receipt.png", { type: "image/png" });
        const intake = {
            text: "Receipt total: $42",
            tags: ["receipt"],
            pipeline: ["<=4B VLM"],
        };
        await expect(new MockMemoryAdapter().uploadDocument(file, intake)).resolves.toMatchObject({
            kind: "image",
            body: intake.text,
            textNative: false,
        });
    });
    it("cites current sources and excludes outdated documents", async () => {
        const store = new MemoryStore(new MockMemoryAdapter());
        await store.load();
        await expect(store.ask("What changed in launch?")).resolves.toMatchObject({ citations: [{ id: "launch-v2" }] });
        await expect(store.ask("What is capacity?")).resolves.toMatchObject({ citations: [] });
    });
    it("keeps local deletion when the adapter has no delete endpoint", async () => {
        const adapter = new MockMemoryAdapter();
        const store = new MemoryStore({
            listDocuments: adapter.listDocuments.bind(adapter),
            uploadDocument: adapter.uploadDocument.bind(adapter),
            askDocuments: adapter.askDocuments.bind(adapter),
            markOutdated: adapter.markOutdated.bind(adapter),
        });
        await store.load();
        adapter.listDocuments = vi.fn().mockRejectedValue(new Error("load should not run"));

        await store.delete("launch-v2");

        expect(store.documents.map((document) => document.id)).not.toContain("launch-v2");
        expect(adapter.listDocuments).not.toHaveBeenCalled();
    });
    it("rejects attempts to mark a missing document outdated", async () => {
        const store = new MemoryStore(new MockMemoryAdapter());
        await store.load();
        await expect(store.markOutdated("missing-document", true)).rejects.toThrow("Document not found.");
    });
    it("marks and restores outdated facts", async () => {
        const store = new MemoryStore(new MockMemoryAdapter());
        await store.load();
        await store.markOutdated("launch-v2", true);
        expect(store.documents[0].outdated).toBe(true);
        await store.markOutdated("launch-v2", false);
        expect(store.documents[0].outdated).toBe(false);
    });
});
