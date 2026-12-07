/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

export type MemoryTier = "Small" | "Medium" | "Large" | "Enterprise";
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
    outdated?: boolean;
    textNative: boolean;
    sizeBytes: number;
}
export interface Citation {
    id: string;
    title: string;
    excerpt: string;
}
export interface VaultAnswer {
    answer: string;
    citations: Citation[];
}
export interface MediumIntakeResult {
    text: string;
    tags: string[];
    pipeline: readonly string[];
}
export interface MemoryAdapter {
    listDocuments(): Promise<MemoryDocument[]>;
    uploadDocument(file: File, body?: string | MediumIntakeResult): Promise<MemoryDocument>;
    askDocuments(question: string): Promise<VaultAnswer>;
    previewDocument?(id: string): Promise<MemoryDocument>;
    deleteDocument?(id: string): Promise<void>;
    markOutdated(id: string, outdated: boolean): Promise<MemoryDocument>;
}
export const SMALL_LIMIT_BYTES = 4 * 1024 * 1024 * 1024;
export const MAX_UPLOAD_FILE_BYTES = 10 * 1024 * 1024;
export const OCR_REQUIRED_ERROR = "Scanned documents need the Paid OCR add-on.";
const TEXT_NATIVE_TYPES = new Set(["text/plain", "text/markdown", "text/csv", "application/pdf", "application/json"]);
export function isTextNativeUpload(file: Pick<File, "name" | "type">): boolean {
    return TEXT_NATIVE_TYPES.has(file.type) || /\.(txt|md|markdown|csv|json|pdf)$/i.test(file.name);
}
export function validateUpload(
    file: Pick<File, "name" | "type" | "size">,
    usedBytes: number,
    limitBytes = SMALL_LIMIT_BYTES,
): string | undefined {
    if (file.size > MAX_UPLOAD_FILE_BYTES) return "Files must be 10 MB or smaller.";
    if (usedBytes + file.size > limitBytes) {
        return limitBytes === SMALL_LIMIT_BYTES
            ? "This upload exceeds the 4 GB Small Files & Memory limit."
            : "This upload exceeds your Files & Memory capacity.";
    }
    if (!isTextNativeUpload(file)) return OCR_REQUIRED_ERROR;
}
const documents: MemoryDocument[] = [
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
        sizeBytes: 14336,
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
        sizeBytes: 8192,
    },
    {
        id: "capacity",
        title: "Q4 capacity forecast",
        collection: "Operations",
        tags: ["forecast"],
        kind: "spreadsheet",
        summary: "Team capacity assumptions for Q4 planning.",
        body: "Delivery capacity is 82% through December.",
        owner: "Alex",
        updatedAt: "2026-10-20",
        version: 3,
        outdated: true,
        textNative: true,
        sizeBytes: 24576,
    },
];
export class MockMemoryAdapter implements MemoryAdapter {
    private readonly records = documents.map((item) => ({ ...item, tags: [...item.tags] }));
    public async listDocuments(): Promise<MemoryDocument[]> {
        return this.records.map((item) => ({ ...item, tags: [...item.tags] }));
    }
    public async uploadDocument(file: File, body: string | MediumIntakeResult = ""): Promise<MemoryDocument> {
        const error = validateUpload(
            file,
            this.records.reduce((sum, item) => sum + item.sizeBytes, 0),
            typeof body === "string" ? SMALL_LIMIT_BYTES : 1024 ** 4,
        );
        if (error && !(typeof body !== "string" && error === OCR_REQUIRED_ERROR)) throw new Error(error);
        const text = typeof body === "string" ? body || (await file.text()) : body.text;
        const isPdf = file.type.includes("pdf") || /\.pdf$/i.test(file.name);
        if (isPdf && typeof body === "string" && !body.trim() && !/\/Font|\bBT\b|\bTj\b/i.test(text)) {
            throw new Error(OCR_REQUIRED_ERROR);
        }
        if (text.includes("\0")) throw new Error("Binary files cannot be uploaded as text-native documents.");
        const item: MemoryDocument = {
            id: crypto.randomUUID(),
            title: file.name.replace(/\.[^.]+$/, ""),
            collection: "Uploads",
            tags: typeof body === "string" ? [] : [...body.tags],
            kind: file.type.includes("pdf") ? "pdf" : file.type.startsWith("image/") ? "image" : "note",
            summary: typeof body === "string" ? "Uploaded text-native document." : "Uploaded with local Medium intake.",
            body: text,
            owner: "You",
            updatedAt: new Date().toISOString().slice(0, 10),
            version: 1,
            textNative: typeof body === "string",
            sizeBytes: file.size,
        };
        this.records.unshift(item);
        return { ...item, tags: [...item.tags] };
    }
    public async askDocuments(question: string): Promise<VaultAnswer> {
        const keyword = question.match(/launch|capacity|voice|brand/i)?.[0].toLowerCase() ?? "__none__";
        const matches = this.records.filter(
            (item) =>
                !item.outdated &&
                !item.supersededBy &&
                `${item.title} ${item.body} ${item.tags.join(" ")}`.toLowerCase().includes(keyword),
        );
        return {
            answer: matches[0]?.body ?? "I couldn’t find a grounded answer in the current files.",
            citations: matches.slice(0, 1).map((item) => ({ id: item.id, title: item.title, excerpt: item.body })),
        };
    }
    public async previewDocument(id: string): Promise<MemoryDocument> {
        const item = this.records.find((record) => record.id === id);
        if (!item) throw new Error("Document not found.");
        return { ...item, tags: [...item.tags] };
    }
    public async deleteDocument(id: string): Promise<void> {
        const index = this.records.findIndex((record) => record.id === id);
        if (index < 0) throw new Error("Document not found.");
        this.records.splice(index, 1);
    }
    public async markOutdated(id: string, outdated: boolean): Promise<MemoryDocument> {
        const item = this.records.find((record) => record.id === id);
        if (!item) throw new Error("Document not found.");
        item.outdated = outdated;
        return { ...item, tags: [...item.tags] };
    }
}
export class MemoryStore {
    public documents: MemoryDocument[] = [];
    public constructor(private readonly adapter: MemoryAdapter) {}
    public async load(): Promise<void> {
        this.documents = await this.adapter.listDocuments();
    }
    public get usedBytes(): number {
        return this.documents.reduce((sum, item) => sum + item.sizeBytes, 0);
    }
    public async upload(file: File, body?: string | MediumIntakeResult): Promise<void> {
        await this.adapter.uploadDocument(file, body);
        await this.load();
    }
    public ask(question: string): Promise<VaultAnswer> {
        return this.adapter.askDocuments(question);
    }
    public async preview(id: string): Promise<MemoryDocument> {
        return this.adapter.previewDocument
            ? this.adapter.previewDocument(id)
            : (this.documents.find((document) => document.id === id) ??
                  Promise.reject(new Error("Document not found.")));
    }
    public async delete(id: string): Promise<void> {
        if (this.adapter.deleteDocument) {
            await this.adapter.deleteDocument(id);
            await this.load();
        } else {
            const before = this.documents.length;
            this.documents = this.documents.filter((document) => document.id !== id);
            if (this.documents.length === before) throw new Error("Document not found.");
        }
    }
    public async markOutdated(id: string, outdated: boolean): Promise<void> {
        await this.adapter.markOutdated(id, outdated);
        await this.load();
    }
}
