/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { z } from "zod";

export type WebAccessState =
    | "queued"
    | "running"
    | "waiting_approval"
    | "succeeded"
    | "failed"
    | "timed_out"
    | "cancelled";
export type WebAccessDecision = "approve" | "deny" | "cancel";
export interface WebAccessSource {
    id: string;
    url: string;
    title?: string;
}
export interface WebAccessLimits {
    maxSources: number;
    maxBytes: number;
    maxRuntimeSeconds: number;
}
interface PendingAction {
    contractVersion: "v1";
    kind: "web_access.pending_action";
    jobId: string;
    requestId: string;
    sessionId: string;
    roomId: string;
    actionId: string;
    operation: string;
    scope: "room" | "workspace" | "session";
    sources: WebAccessSource[];
    limits: WebAccessLimits;
}
export interface WebAccessJob extends Omit<PendingAction, "contractVersion" | "kind"> {
    contractVersion: "v1";
    kind: "web_access.job";
    state: WebAccessState;
    queue: { position: number; queuedAt: string };
    quota: { remainingToday: number; resetAt: string };
    pendingAction?: PendingAction;
    pendingActionHash?: string;
    preSubmitScreenshot?: string;
    approvalReceipt?: unknown;
    revision: number;
    issuedAt: string;
    updatedAt: string;
    result?: {
        summary: string;
        artifacts: string[];
        sources: WebAccessSource[];
        retryable: boolean;
    };
}
export interface CreateWebAccessJob extends Omit<PendingAction, "contractVersion" | "kind" | "jobId"> {
    contractVersion: "v1";
    kind: "web_access.job.create.request";
}

function isHttpUrl(value: string): boolean {
    try {
        return ["http:", "https:"].includes(new URL(value).protocol);
    } catch {
        return false;
    }
}
export function safeScreenshotSrc(value?: string): string | undefined {
    if (!value) return undefined;
    // Only broker raster images; SVG and script-capable/ambiguous URLs stay inert text-free.
    if (/^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/]+={0,2}$/i.test(value)) return value;
    return isHttpUrl(value) ? value : undefined;
}
const sourceSchema = z.object({
    id: z.string().min(1),
    url: z.url().refine(isHttpUrl, {
        message: "Source URL must use http or https",
    }),
    title: z.string().optional(),
});
const limitsSchema = z.object({
    maxSources: z.number().int().min(1).max(1),
    maxBytes: z.number().int().min(1).max(10485760),
    maxRuntimeSeconds: z.number().int().min(1).max(300),
});
const pendingActionSchema = z.object({
    contractVersion: z.literal("v1"),
    kind: z.literal("web_access.pending_action"),
    jobId: z.string().min(1),
    requestId: z.string().min(1),
    sessionId: z.string().min(1),
    roomId: z.string().min(1),
    actionId: z.string().min(1),
    operation: z.string().min(1),
    scope: z.enum(["room", "workspace", "session"]),
    sources: z.array(sourceSchema).length(1),
    limits: limitsSchema,
});
const jobSchema = z.object({
    contractVersion: z.literal("v1"),
    kind: z.literal("web_access.job"),
    jobId: z.string().min(1),
    requestId: z.string().min(1),
    sessionId: z.string().min(1),
    roomId: z.string().min(1),
    actionId: z.string().min(1),
    operation: z.string().min(1),
    scope: z.enum(["room", "workspace", "session"]),
    sources: z.array(sourceSchema).length(1),
    limits: limitsSchema,
    state: z.enum(["queued", "running", "waiting_approval", "succeeded", "failed", "timed_out", "cancelled"]),
    queue: z.object({ position: z.number().int().nonnegative(), queuedAt: z.string() }),
    quota: z.object({ remainingToday: z.number().int().nonnegative(), resetAt: z.iso.datetime({ offset: true }) }),
    pendingAction: pendingActionSchema.optional(),
    pendingActionHash: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
    preSubmitScreenshot: z
        .string()
        .refine((value) => safeScreenshotSrc(value) !== undefined, {
            message: "Screenshot must be an http(s) URL or base64 PNG, JPEG, or WebP data URL",
        })
        .optional(),
    approvalReceipt: z.unknown().optional(),
    revision: z.number().int().nonnegative(),
    issuedAt: z.string(),
    updatedAt: z.string(),
    result: z
        .object({
            summary: z.string(),
            artifacts: z.array(z.string()),
            sources: z.array(sourceSchema).length(1),
            retryable: z.boolean(),
        })
        .optional(),
});
const errorSchema = z.object({
    error: z.object({
        code: z.string(),
        httpStatus: z.number(),
        message: z.string(),
        retryable: z.boolean(),
        retryAfterSeconds: z.number().optional(),
        fields: z.record(z.string(), z.unknown()).optional(),
    }),
});

export type WebAccessFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
export interface WebAccessClientOptions {
    baseUrl?: string;
    fetcher?: WebAccessFetcher;
    csrfToken?: string | (() => string | undefined | Promise<string | undefined>);
    timeoutMs?: number;
}
export class WebAccessError extends Error {
    public constructor(
        message: string,
        public readonly status?: number,
        public readonly code?: string,
        public readonly retryable = false,
    ) {
        super(message);
        this.name = "WebAccessError";
    }
}
function messageForError(status: number, fallback: string): string {
    if (status === 401) return "Sign in again to use WebAccess.";
    if (status === 403 || status === 503) return "WebAccess is not available for this workspace.";
    if (status === 429) return "The WebAccess daily limit was reached. Try again later.";
    if (status >= 500) return "WebAccess is temporarily unavailable. Please retry.";
    return fallback;
}

let fallbackRequestIdCounter = 0;
function createRequestId(): string {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();

    // Request ids provide idempotency, not authentication. Prefer cryptographically secure
    // randomness whenever available, retaining Math.random only for legacy environments.
    fallbackRequestIdCounter = (fallbackRequestIdCounter + 1) % 0x100000000;
    const bytes = new Uint8Array(16);
    if (globalThis.crypto?.getRandomValues) {
        globalThis.crypto.getRandomValues(bytes);
    } else {
        bytes.forEach((_, index) => (bytes[index] = Math.floor(Math.random() * 256)));
    }
    bytes[0] ^= fallbackRequestIdCounter & 0xff;
    bytes[1] ^= (fallbackRequestIdCounter >>> 8) & 0xff;
    bytes[2] ^= (fallbackRequestIdCounter >>> 16) & 0xff;
    bytes[3] ^= (fallbackRequestIdCounter >>> 24) & 0xff;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function validatedBaseUrl(value: string): string {
    // Credentials and CSRF tokens are same-origin only. Reject absolute, protocol-relative,
    // backslash-confused and non-path forms before any token callback or fetch can run.
    if (!/^\/[^/\\]/.test(value)) throw new TypeError("WebAccess baseUrl must be a same-origin absolute path");
    const parsed = new URL(value, "https://webaccess.invalid");
    if (parsed.origin !== "https://webaccess.invalid" || parsed.username || parsed.password)
        throw new TypeError("WebAccess baseUrl must be a same-origin absolute path");
    return value.replace(/\/$/, "");
}

const MAX_REQUEST_IDS = 256;
export class WebAccessClient {
    private readonly baseUrl: string;
    private readonly fetcher: WebAccessFetcher;
    private readonly csrfToken: WebAccessClientOptions["csrfToken"];
    private readonly timeoutMs: number;
    private readonly requestIds = new Map<string, string>();
    public constructor({
        baseUrl = "/api/webaccess/v1",
        fetcher = fetch,
        csrfToken,
        timeoutMs = 30000,
    }: WebAccessClientOptions = {}) {
        this.baseUrl = validatedBaseUrl(baseUrl);
        this.fetcher = fetcher;
        this.csrfToken = csrfToken;
        this.timeoutMs = timeoutMs;
    }
    public createJob(request: CreateWebAccessJob): Promise<WebAccessJob> {
        return this.request("/jobs", { method: "POST", body: JSON.stringify(request) });
    }
    public getJob(id: string): Promise<WebAccessJob> {
        return this.request(`/jobs/${encodeURIComponent(id)}`);
    }
    public submitDecision(job: WebAccessJob, decision: WebAccessDecision): Promise<WebAccessJob> {
        if (job.state !== "waiting_approval" || !job.pendingActionHash || !job.pendingAction) {
            throw new WebAccessError("This approval is no longer pending.", 409, "REVISION_CONFLICT");
        }
        const sources = job.pendingAction.sources;
        if (sources.length !== 1 || JSON.stringify(job.sources) !== JSON.stringify(sources))
            throw new WebAccessError(
                "The pending action must contain exactly one source URL.",
                422,
                "VALIDATION_FAILED",
            );
        const url = sources[0].url;
        const requestKey = [job.jobId, job.revision, job.pendingActionHash, decision].join(":");
        let requestId = this.requestIds.get(requestKey);
        if (requestId) {
            this.requestIds.delete(requestKey);
            this.requestIds.set(requestKey, requestId);
        } else {
            requestId = createRequestId();
            if (this.requestIds.size >= MAX_REQUEST_IDS) {
                const oldestKey = this.requestIds.keys().next().value;
                if (oldestKey) this.requestIds.delete(oldestKey);
            }
            this.requestIds.set(requestKey, requestId);
        }
        return this.request(`/jobs/${encodeURIComponent(job.jobId)}/decision`, {
            method: "POST",
            body: JSON.stringify({
                contractVersion: "v1",
                kind: "web_access.decision.request",
                jobId: job.jobId,
                decision,
                requestId,
                expectedRevision: job.revision,
                actionHash: job.pendingActionHash,
                url,
            }),
        });
    }
    private async request(path: string, init: RequestInit = {}): Promise<WebAccessJob> {
        const token = typeof this.csrfToken === "function" ? await this.csrfToken() : this.csrfToken;
        const headers = new Headers(init.headers);
        headers.set("Accept", "application/json");
        if (init.method === "POST") {
            if (!token?.trim())
                throw new WebAccessError("WebAccess cannot confirm this request. Refresh and retry.", 403, "FORBIDDEN");
            headers.set("Content-Type", "application/json");
            headers.set("X-CSRF-Token", token);
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);
        try {
            const response = await this.fetcher(`${this.baseUrl}${path}`, {
                ...init,
                headers,
                credentials: "include",
                signal: controller.signal,
            });
            if (!response.ok) {
                let parsed: z.infer<typeof errorSchema> | undefined;
                try {
                    parsed = errorSchema.parse(await response.json());
                } catch {
                    /* fallback below */
                }
                if (parsed)
                    throw new WebAccessError(
                        messageForError(parsed.error.httpStatus, parsed.error.message),
                        parsed.error.httpStatus,
                        parsed.error.code,
                        parsed.error.retryable,
                    );
                throw new WebAccessError(
                    messageForError(response.status, "The WebAccess request could not be completed."),
                    response.status,
                    "UPSTREAM_FAILED",
                    response.status >= 500 || response.status === 429,
                );
            }
            const parsed = jobSchema.safeParse(await response.json());
            if (!parsed.success)
                throw new WebAccessError("WebAccess returned an invalid job response.", 502, "UPSTREAM_FAILED", true);
            return parsed.data;
        } catch (error) {
            if (error instanceof WebAccessError) throw error;
            if (controller.signal.aborted)
                throw new WebAccessError("WebAccess timed out. Please retry.", 504, "UPSTREAM_TIMEOUT", true);
            throw new WebAccessError(
                "WebAccess could not connect. Check your connection and retry.",
                503,
                "SERVICE_UNAVAILABLE",
                true,
            );
        } finally {
            clearTimeout(timer);
        }
    }
}
