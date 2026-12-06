/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it } from "vitest";
import { MockMemoryAdapter, MemoryStore, MAX_UPLOAD_FILE_BYTES, SMALL_LIMIT_BYTES, validateUpload } from "./MemoryAdapter";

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
    it("enforces the 4 GB Small limit", () => {
        expect(validateUpload({ name: "brief.txt", type: "text/plain", size: 2 }, SMALL_LIMIT_BYTES - 1)).toContain(
            "4 GB",
        );
    });
    it("rejects files larger than the per-file limit before reading them", async () => {
        const file = new File(["oversized"], "oversized.txt", { type: "text/plain" });
        Object.defineProperty(file, "size", { value: MAX_UPLOAD_FILE_BYTES + 1 });
        file.text = async () => {
            throw new Error("file.text() must not be called");
        };
        await expect(new MockMemoryAdapter().uploadDocument(file)).rejects.toThrow("10 MB or smaller");
    });
    it("rejects NUL-byte binary payloads", async () => {
        const file = new File(["hidden\0payload"], "binary.pdf", { type: "application/pdf" });
        await expect(new MockMemoryAdapter().uploadDocument(file)).rejects.toThrow("Binary files cannot be uploaded");
    });
    it("cites current sources and excludes outdated documents", async () => {
        const store = new MemoryStore(new MockMemoryAdapter());
        await store.load();
        await expect(store.ask("What changed in launch?")).resolves.toMatchObject({ citations: [{ id: "launch-v2" }] });
        await expect(store.ask("What is capacity?")).resolves.toMatchObject({ citations: [] });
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
