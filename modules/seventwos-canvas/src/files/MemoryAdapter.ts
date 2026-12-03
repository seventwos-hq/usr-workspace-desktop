/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

export type MemoryTier = "small" | "medium" | "large";
export type DocumentKind = "note" | "pdf" | "image" | "spreadsheet";
export interface MemoryDocument {
    id: string;
    title: string;
    collection: string;
    tags: string[];
    kind: DocumentKind;
    summary: string;
    body: string;
    owner: string;
    updatedAt: string;
    version: number;
    supersededBy?: string;
    textNative: boolean;
}
export interface VaultAnswer {
    answer: string;
    sourceIds: string[];
}
export interface MemoryAdapter {
    listDocuments(): Promise<MemoryDocument[]>;
    askDocuments(collection: string, question: string): Promise<VaultAnswer>;
}
const documents: MemoryDocument[] = [
    {
        id: "launch-v1",
        title: "Launch brief v1",
        collection: "Strategy",
        tags: ["launch", "brief"],
        kind: "pdf",
        summary: "Initial positioning and launch checklist.",
        body: "The first draft proposes a phased customer launch.",
        owner: "Mara",
        updatedAt: "2026-10-03",
        version: 1,
        supersededBy: "launch-v2",
        textNative: true,
    },
    {
        id: "launch-v2",
        title: "Launch brief v2",
        collection: "Strategy",
        tags: ["launch", "approved"],
        kind: "note",
        summary: "Approved launch plan and ownership.",
        body: "The launch plan consolidates the pilot into a two-week rollout, assigns launch ownership to Maya, and keeps weekly risk reviews.",
        owner: "Maya",
        updatedAt: "2026-11-18",
        version: 2,
        textNative: true,
    },
    {
        id: "brand-notes",
        title: "Brand voice notes",
        collection: "Brand",
        tags: ["voice", "approved"],
        kind: "note",
        summary: "Short, warm, practical writing guidance.",
        body: "Use direct language. Lead with the outcome. Prefer short sentences.",
        owner: "Theo",
        updatedAt: "2026-11-25",
        version: 1,
        textNative: true,
    },
    {
        id: "receipt-scan",
        title: "Receipt scan",
        collection: "Operations",
        tags: ["finance", "october"],
        kind: "image",
        summary: "A scanned supplier receipt awaiting text extraction.",
        body: "",
        owner: "Nina",
        updatedAt: "2026-11-02",
        version: 1,
        textNative: false,
    },
    {
        id: "forecast",
        title: "Q4 capacity forecast",
        collection: "Operations",
        tags: ["forecast", "capacity"],
        kind: "spreadsheet",
        summary: "Team capacity assumptions for Q4 planning.",
        body: "Delivery capacity is 82% through December.",
        owner: "Alex",
        updatedAt: "2026-11-20",
        version: 3,
        textNative: true,
    },
];
export class MockMemoryAdapter implements MemoryAdapter {
    public async listDocuments(): Promise<MemoryDocument[]> {
        return documents.map((item) => ({ ...item, tags: [...item.tags] }));
    }
    public async askDocuments(collection: string, question: string): Promise<VaultAnswer> {
        const matches = documents.filter(
            (item) =>
                (collection === "All" ||
                    collection.toLowerCase() === "launch" ||
                    item.collection.toLowerCase() === collection.toLowerCase()) &&
                `${item.title} ${item.body} ${item.tags.join(" ")}`.toLowerCase().includes("launch") &&
                !item.supersededBy,
        );
        return {
            answer: matches[0]
                ? `${matches[0].body} This answer is grounded in the current launch brief.`
                : `No grounded documents matched “${question}”.`,
            sourceIds: matches.slice(0, 1).map((item) => item.id),
        };
    }
}
export class MemoryStore {
    public documents: MemoryDocument[] = [];
    public constructor(private readonly adapter: MemoryAdapter) {}
    public async load(): Promise<void> {
        this.documents = await this.adapter.listDocuments();
    }
    public ask(collection: string, question: string): Promise<VaultAnswer> {
        return this.adapter.askDocuments(collection, question);
    }
    public ocrGate(id: string): { available: true } | { available: false; addon: "Paid OCR" } {
        return this.documents.find((item) => item.id === id)?.textNative
            ? { available: true }
            : { available: false, addon: "Paid OCR" };
    }
}
