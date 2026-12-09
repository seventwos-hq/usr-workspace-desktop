/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { z } from "zod";
import { KanbanColumn, TaskSchema, type Task } from "./TaskSchema";

export const PlanSchema = z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    status: z.enum(["proposed", "active", "superseded"]),
});
export type Plan = z.infer<typeof PlanSchema>;
const StateSchema = z.object({
    tasks: z.array(TaskSchema),
    plans: z.array(PlanSchema).default([]),
    revision: z.number().int().nonnegative(),
});
const ResultSchema = StateSchema.extend({
    contractVersion: z.literal("v1"),
    kind: z.literal("plans.mutation.result"),
    requestId: z.string().min(1),
});
const UpstreamErrorSchema = z.object({
    code: z.string().trim().min(1).max(100),
    httpStatus: z.number().int().min(400).max(599),
    message: z
        .string()
        .trim()
        .min(1)
        .max(240)
        .refine((value) => Array.from(value).every((char) => char >= " " && char !== "\u007F")),
    retryable: z.boolean(),
    retryAfterSeconds: z.number().int().nonnegative().optional(),
});
export type PlansMutation =
    | { kind: "plan.create"; planId: string; name: string }
    | { kind: "plan.status.set"; planId: string; status: Plan["status"] }
    | { kind: "task.column.set"; taskId: string; kanbanColumn: Task["kanbanColumn"] }
    | { kind: "task.dates.set"; taskId: string; start: string; end: string }
    | { kind: "task.parent.set"; taskId: string; parentId?: string };
export interface PlansState {
    tasks: Task[];
    plans: Plan[];
    revision: number;
}
export interface PlansSequencerOptions {
    fetcher?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    csrfToken: string | (() => string | undefined | Promise<string | undefined>);
    roomId: string;
    sessionId: string;
    baseUrl?: string;
}
export class PlansSequencerRequestError extends Error {
    public constructor(
        message: string,
        public readonly httpStatus: number,
        public readonly code = "REQUEST_FAILED",
        public readonly retryable = false,
    ) {
        super(message);
        this.name = "PlansSequencerRequestError";
    }
}
export class PlansSequencerConflictError extends PlansSequencerRequestError {
    public constructor(
        message = "The plan changed in another session. Review the updated plan and retry.",
        code = "PLAN_CONFLICT",
        retryable = false,
    ) {
        super(message, 409, code, retryable);
        this.name = "PlansSequencerConflictError";
    }
}
function upstreamFailure(
    response: Response,
    payload: unknown,
    fallbackMessage = "The plan could not be saved. Your change was not confirmed.",
): PlansSequencerRequestError {
    const parsed = UpstreamErrorSchema.safeParse(
        payload && typeof payload === "object" && "error" in payload ? payload.error : undefined,
    );
    const detail = parsed.success && parsed.data.httpStatus === response.status ? parsed.data : undefined;
    if (response.status === 409) {
        return new PlansSequencerConflictError(detail?.message, detail?.code, detail?.retryable);
    }
    const fallback =
        response.status === 401
            ? { code: "SESSION_EXPIRED", message: "Your workspace session expired. Reopen the workspace and retry." }
            : response.status === 403
              ? { code: "SESSION_FORBIDDEN", message: "This workspace is not available for the current account." }
              : { code: "REQUEST_FAILED", message: fallbackMessage };
    return new PlansSequencerRequestError(
        detail?.message ?? fallback.message,
        response.status,
        detail?.code ?? fallback.code,
        detail?.retryable ?? false,
    );
}
function normalizeBaseUrl(value = ""): string {
    const baseUrl = value.trim();
    if (!baseUrl) return "";
    if (baseUrl.startsWith("/") && !baseUrl.startsWith("//") && !baseUrl.includes("\\")) {
        const relative = new URL(baseUrl, "https://plans.invalid");
        if (!relative.search && !relative.hash) return baseUrl.replace(/\/+$/, "");
    }
    let url: URL;
    try {
        url = new URL(baseUrl);
    } catch {
        throw new Error("The plans endpoint URL configuration is invalid.");
    }
    if (
        !["https:", "http:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        typeof location === "undefined" ||
        !location.origin ||
        location.origin === "null" ||
        url.origin !== location.origin
    ) {
        throw new Error("The plans endpoint URL configuration is invalid.");
    }
    return url.href.replace(/\/+$/, "");
}

export class PlansSequencerAdapter {
    private readonly fetcher: NonNullable<PlansSequencerOptions["fetcher"]>;
    private readonly baseUrl: string;
    private readonly completed = new Set<string>();
    private readonly pending = new Map<string, Promise<PlansState>>();
    public tasks: Task[] = [];
    public plans: Plan[] = [];
    public revision = 0;

    public constructor(private readonly options: PlansSequencerOptions) {
        this.baseUrl = normalizeBaseUrl(options.baseUrl);
        this.fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
    }

    public async load(): Promise<PlansState> {
        const response = await this.fetcher(this.url("/api/plans/v1/state"), {
            headers: await this.headers(false),
            credentials: "include",
        });
        const payload: unknown = await response.json().catch(() => undefined);
        if (response.status !== 200)
            throw upstreamFailure(response, payload, "The persisted plan could not be loaded.");
        const parsed = ResultSchema.safeParse(payload);
        if (!parsed.success) throw new Error("The persisted plan response was invalid.");
        return this.accept(parsed.data);
    }

    public async mutate(mutation: PlansMutation, requestId: string = crypto.randomUUID()): Promise<PlansState> {
        if (this.completed.has(requestId)) {
            return { tasks: this.tasks, plans: this.plans, revision: this.revision };
        }
        const inFlight = this.pending.get(requestId);
        if (inFlight) return inFlight;
        this.validate(mutation);
        const operation = this.send(mutation, requestId);
        this.pending.set(requestId, operation);
        try {
            return await operation;
        } finally {
            this.pending.delete(requestId);
        }
    }

    private async send(mutation: PlansMutation, requestId: string): Promise<PlansState> {
        let response: Response;
        try {
            response = await this.fetcher(this.url("/api/plans/v1/mutate"), {
                method: "POST",
                headers: await this.headers(true),
                credentials: "include",
                body: JSON.stringify({
                    contractVersion: "v1",
                    kind: "plans.mutation.request",
                    requestId,
                    sessionId: this.options.sessionId,
                    roomId: this.options.roomId,
                    expectedRevision: this.revision,
                    mutation,
                }),
            });
        } catch {
            throw new Error("The plan could not be saved. Check your connection and retry.");
        }
        const payload: unknown = await response.json().catch(() => undefined);
        if (response.status === 409) {
            const current =
                payload && typeof payload === "object" && "current" in payload ? payload.current : undefined;
            const parsed = ResultSchema.safeParse(current);
            if (parsed.success) this.accept(parsed.data);
            throw upstreamFailure(response, payload);
        }
        if (response.status !== 200) throw upstreamFailure(response, payload);
        const parsed = ResultSchema.safeParse(payload);
        if (!parsed.success || parsed.data.requestId !== requestId) {
            throw new Error("The plan returned an invalid confirmation.");
        }
        const state = this.accept(parsed.data);
        this.completed.add(requestId);
        if (this.completed.size > 100) {
            const oldest = this.completed.values().next().value;
            if (oldest !== undefined) this.completed.delete(oldest);
        }
        return state;
    }

    private accept(value: z.infer<typeof ResultSchema>): PlansState {
        this.tasks = value.tasks;
        this.plans = value.plans;
        this.revision = value.revision;
        return { tasks: this.tasks, plans: this.plans, revision: this.revision };
    }

    private url(path: string): string {
        return `${this.baseUrl}${path}`;
    }

    private async headers(json: boolean): Promise<Headers> {
        const csrfToken =
            typeof this.options.csrfToken === "function" ? await this.options.csrfToken() : this.options.csrfToken;
        if (!csrfToken?.trim()) throw new Error("The plans session is missing a fresh CSRF token.");
        return new Headers({
            "Accept": "application/json",
            ...(json ? { "Content-Type": "application/json" } : {}),
            "X-CSRF-Token": csrfToken,
        });
    }

    private validate(mutation: PlansMutation): void {
        if (mutation.kind === "plan.create") {
            z.string().min(1).parse(mutation.planId);
            z.string().trim().min(1).parse(mutation.name);
            if (this.plans.some((plan) => plan.id === mutation.planId)) throw new Error("The plan already exists.");
            return;
        }
        if (mutation.kind === "plan.status.set") {
            if (!this.plans.some((plan) => plan.id === mutation.planId))
                throw new Error("The selected plan no longer exists.");
            PlanSchema.shape.status.parse(mutation.status);
            return;
        }
        const flattened = flatten(this.tasks);
        const selected = flattened.find((item) => item.id === mutation.taskId);
        if (!selected) throw new Error("The selected task no longer exists.");
        if (mutation.kind === "task.column.set") KanbanColumn.parse(mutation.kanbanColumn);
        if (mutation.kind === "task.dates.set") {
            TaskSchema.parse({ ...selected, start: mutation.start, end: mutation.end });
        }
        if (mutation.kind === "task.parent.set") {
            if (mutation.parentId === selected.id) throw new Error("A task cannot be its own parent.");
            if (mutation.parentId && !flattened.some((item) => item.id === mutation.parentId)) {
                throw new Error("The selected parent does not exist.");
            }
            if (mutation.parentId && descendantsOf(selected).has(mutation.parentId)) {
                throw new Error("A task cannot depend on its descendant.");
            }
        }
    }
}
function flatten(tasks: Task[]): Task[] {
    return tasks.flatMap((item) => [item, ...flatten(item.children ?? [])]);
}
function descendantsOf(root: Task): Set<string> {
    return new Set(flatten(root.children ?? []).map((item) => item.id));
}
