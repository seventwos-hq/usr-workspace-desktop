/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it } from "vitest";
import { MockMemoryAdapter, MemoryStore } from "./MemoryAdapter";

describe("MemoryStore", () => {
    it("loads documents with version chains and query answers from a typed mock adapter", async () => {
        const store = new MemoryStore(new MockMemoryAdapter());
        await store.load();
        expect(store.documents).toHaveLength(5);
        expect(store.documents.find((item) => item.version === 1)?.supersededBy).toBe("launch-v2");
        await expect(store.ask("launch", "What changed?")).resolves.toMatchObject({ sourceIds: ["launch-v2"] });
    });

    it("reports OCR as paid for image-native documents", async () => {
        const store = new MemoryStore(new MockMemoryAdapter());
        await store.load();
        expect(store.ocrGate("receipt-scan")).toMatchObject({ available: false, addon: "Paid OCR" });
        expect(store.ocrGate("brand-notes")).toMatchObject({ available: true });
    });
});
