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
    csrfToken: string | (() => string);
    roomId: string;
    sessionId: string;
    baseUrl?: string;
}
export class PlansSequencerConflictError extends Error {
    public constructor(message = "The plan changed in another session. Review the updated plan and retry.") {
        super(message);
        this.name = "PlansSequencerConflictError";
    }
}
function safeOrigin(value: string): string {
    let url: URL;
    try {
        url = new URL(value.trim());
    } catch {
        throw new Error("The workspace address is invalid.");
    }
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        throw new Error("The workspace address is invalid.");
    }
    return `${url.origin}${url.pathname.replace(/\/$/, "")}`;
}
function requestToken(token: string | (() => string)): string {
    return typeof token === "function" ? token() : token;
}

export class PlansSequencerAdapter {
    private readonly fetcher: NonNullable<PlansSequencerOptions["fetcher"]>;
    private readonly baseUrl?: string;
    private readonly completed = new Map<string, PlansState>();
    private readonly pending = new Map<string, Promise<PlansState>>();
    public tasks: Task[] = [];
    public plans: Plan[] = [];
    public revision = 0;

    public constructor(private readonly options: PlansSequencerOptions) {
        this.fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
        this.baseUrl = options.baseUrl ? safeOrigin(options.baseUrl) : undefined;
    }

    public async load(): Promise<PlansState> {
        const response = await this.fetcher(this.url("/api/plans/v1/state"), {
            headers: this.headers(false),
            credentials: "include",
        });
        if (response.status !== 200) throw new Error("The persisted plan could not be loaded.");
        const parsed = ResultSchema.safeParse(await response.json());
        if (!parsed.success) throw new Error("The persisted plan response was invalid.");
        return this.accept(parsed.data);
    }

    public async mutate(mutation: PlansMutation, requestId: string = crypto.randomUUID()): Promise<PlansState> {
        const duplicate = this.completed.get(requestId);
        if (duplicate) return duplicate;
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
                headers: this.headers(true),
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
            throw new PlansSequencerConflictError();
        }
        if (response.status !== 200) throw new Error("The plan could not be saved. Your change was not confirmed.");
        const parsed = ResultSchema.safeParse(payload);
        if (!parsed.success || parsed.data.requestId !== requestId) {
            throw new Error("The plan returned an invalid confirmation.");
        }
        const state = this.accept(parsed.data);
        this.completed.set(requestId, state);
        return state;
    }

    private accept(value: z.infer<typeof ResultSchema>): PlansState {
        this.tasks = value.tasks;
        this.plans = value.plans;
        this.revision = value.revision;
        return { tasks: this.tasks, plans: this.plans, revision: this.revision };
    }

    private url(path: string): string {
        return `${this.baseUrl ?? ""}${path}`;
    }

    private csrfToken(): string {
        return requestToken(this.options.csrfToken);
    }

    private headers(json: boolean): Headers {
        return new Headers({
            "Accept": "application/json",
            ...(json ? { "Content-Type": "application/json" } : {}),
            "X-CSRF-Token": this.csrfToken(),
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
