/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { z } from "zod";
import type { MemoryAdapter, MemoryDocument, MediumIntakeResult, VaultAnswer } from "./MemoryAdapter";

const documentSchema = z.object({
    id: z.string().min(1),
    title: z.string(),
    collection: z.string(),
    tags: z.array(z.string()),
    kind: z.enum(["note", "pdf", "image", "spreadsheet"]),
    summary: z.string(),
    body: z.string(),
    owner: z.string(),
    updatedAt: z.string(),
    version: z.number().finite(),
    supersededBy: z.string().optional(),
    outdated: z.boolean().optional(),
    textNative: z.boolean(),
    sizeBytes: z.number().finite().nonnegative(),
});
const answerSchema = z.object({
    answer: z.string(),
    citations: z.array(z.object({ id: z.string(), title: z.string(), excerpt: z.string() })),
});
export type VaultFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
export interface VaultApiClientOptions {
    baseUrl?: string;
    fetcher?: VaultFetcher;
    accessToken?: string | (() => string | undefined | Promise<string | undefined>);
}
export class VaultApiError extends Error {
    public constructor(
        message: string,
        public readonly status?: number,
    ) {
        super(message);
        this.name = "VaultApiError";
    }
}
function errorForStatus(status: number): VaultApiError {
    if (status === 401) return new VaultApiError("Sign in again to access Files & Memory.", status);
    if (status === 403) return new VaultApiError("You do not have permission to access this document.", status);
    if (status === 413) return new VaultApiError("This file is too large to upload.", status);
    if (status >= 500) return new VaultApiError("Files & Memory is temporarily unavailable. Please retry.", status);
    return new VaultApiError("The Files & Memory request could not be completed.", status);
}
export class VaultApiClient implements MemoryAdapter {
    private readonly baseUrl: string;
    private readonly fetcher: VaultFetcher;
    private readonly accessToken: VaultApiClientOptions["accessToken"];
    public constructor({
        baseUrl = "/api/files-memory",
        fetcher = (input, init) => fetch(input, init),
        accessToken,
    }: VaultApiClientOptions = {}) {
        this.baseUrl = baseUrl.replace(/\/$/, "");
        this.fetcher = fetcher;
        this.accessToken = accessToken;
    }
    public async listDocuments(): Promise<MemoryDocument[]> {
        const parsed = z
            .union([z.object({ documents: z.array(documentSchema) }), z.array(documentSchema)])
            .safeParse(await this.request("/documents", {}));
        if (!parsed.success) throw new VaultApiError("Files & Memory returned an invalid document list.");
        return Array.isArray(parsed.data) ? parsed.data : parsed.data.documents;
    }
    public async previewDocument(id: string): Promise<MemoryDocument> {
        const parsed = documentSchema.safeParse(await this.request(`/documents/${encodeURIComponent(id)}`, {}));
        if (!parsed.success) throw new VaultApiError("The document preview could not be loaded.");
        return parsed.data;
    }
    public async uploadDocument(file: File, intake?: string | MediumIntakeResult): Promise<MemoryDocument> {
        const form = new FormData();
        form.set("file", file);
        if (intake && typeof intake !== "string") form.set("intake", JSON.stringify(intake));
        const parsed = documentSchema.safeParse(await this.request("/documents", { method: "POST", body: form }));
        if (!parsed.success) throw new VaultApiError("The uploaded document could not be confirmed.");
        return parsed.data;
    }
    public async deleteDocument(id: string): Promise<void> {
        await this.request(`/documents/${encodeURIComponent(id)}`, { method: "DELETE" }, true);
    }
    public async askDocuments(question: string): Promise<VaultAnswer> {
        const parsed = answerSchema.safeParse(
            await this.request("/search", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ query: question }),
            }),
        );
        if (!parsed.success) throw new VaultApiError("Files & Memory returned an invalid answer.");
        return parsed.data;
    }
    public async markOutdated(id: string, outdated: boolean): Promise<MemoryDocument> {
        const parsed = documentSchema.safeParse(
            await this.request(`/documents/${encodeURIComponent(id)}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ outdated }),
            }),
        );
        if (!parsed.success) throw new VaultApiError("The document update could not be confirmed.");
        return parsed.data;
    }
    private async request(path: string, init: RequestInit, allowEmpty = false): Promise<unknown> {
        const token = typeof this.accessToken === "function" ? await this.accessToken() : this.accessToken;
        if (!token?.trim()) throw new VaultApiError("Sign in again to access Files & Memory.", 401);
        const headers = new Headers(init.headers);
        headers.set("Authorization", `Bearer ${token}`);
        headers.set("Accept", "application/json");
        let response: Response;
        try {
            response = await this.fetcher(`${this.baseUrl}${path}`, { ...init, headers });
        } catch {
            throw new VaultApiError("Files & Memory could not connect. Check your connection and retry.");
        }
        if (!response.ok) throw errorForStatus(response.status);
        if (allowEmpty && response.status === 204) return undefined;
        try {
            const text = await response.text();
            return allowEmpty && !text.trim() ? undefined : JSON.parse(text || "null");
        } catch {
            throw new VaultApiError("Files & Memory returned an unreadable response.");
        }
    }
}
