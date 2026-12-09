/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it } from "vitest";
import {
    PlansSequencerAdapter,
    PlansSequencerConflictError,
    PlansSequencerRequestError,
    type PlansMutation,
    type PlansState,
} from "./PlansSequencerAdapter";
import { task } from "./TaskSchema";

const base = task({
    id: "1",
    name: "Launch",
    assignee: "Alex",
    start: "2026-01-01",
    end: "2026-01-03",
    status: "In Progress",
    kanbanColumn: "In Progress",
});
const child = task({
    id: "2",
    parentId: "1",
    name: "Child",
    assignee: "Alex",
    start: "2026-01-01",
    end: "2026-01-03",
    status: "In Progress",
    kanbanColumn: "In Progress",
});
type StateResponse = PlansState & { contractVersion: "v1"; kind: "plans.mutation.result"; requestId: string };
function response(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
function requestUrl(input: RequestInfo | URL): string {
    return typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
}
function requestBody(init?: RequestInit): string {
    if (typeof init?.body !== "string") throw new Error("Expected a string request body");
    return init.body;
}
function server(initialTasks = [base]) {
    let state: PlansState = { tasks: initialTasks, plans: [], revision: 0 };
    const seen = new Map<string, StateResponse>();
    const calls: { input: RequestInfo | URL; init?: RequestInit }[] = [];
    const result = (requestId: string): StateResponse => ({
        ...state,
        contractVersion: "v1",
        kind: "plans.mutation.result",
        requestId,
    });
    const fetcher = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        calls.push({ input, init });
        if (requestUrl(input).endsWith("/state")) return response(200, result("load"));
        const body = JSON.parse(requestBody(init));
        const duplicate = seen.get(body.requestId);
        if (duplicate) return response(200, duplicate);
        if (body.expectedRevision !== state.revision) return response(409, { current: result("winner") });
        const mutation = body.mutation as PlansMutation;
        if (mutation.kind === "task.column.set")
            state = {
                ...state,
                tasks: state.tasks.map((item) =>
                    item.id === mutation.taskId ? { ...item, kanbanColumn: mutation.kanbanColumn } : item,
                ),
            };
        if (mutation.kind === "plan.create")
            state = {
                ...state,
                plans: [...state.plans, { id: mutation.planId, name: mutation.name, status: "proposed" }],
            };
        if (mutation.kind === "plan.status.set")
            state = {
                ...state,
                plans: state.plans.map((plan) =>
                    plan.id === mutation.planId ? { ...plan, status: mutation.status } : plan,
                ),
            };
        state = { ...state, revision: state.revision + 1 };
        const confirmed = result(body.requestId);
        seen.set(body.requestId, confirmed);
        return response(200, confirmed);
    };
    return { fetcher, calls, getState: () => state };
}
function adapter(fetcher: ReturnType<typeof server>["fetcher"], sessionId = "user-a"): PlansSequencerAdapter {
    return new PlansSequencerAdapter({ fetcher, csrfToken: "csrf", roomId: "!room:test", sessionId });
}

describe("PlansSequencerAdapter", () => {
    it("proves two-user 200 then 409 without optimistic success", async () => {
        const backend = server();
        const first = adapter(backend.fetcher, "user-a");
        const second = adapter(backend.fetcher, "user-b");
        await Promise.all([first.load(), second.load()]);
        await first.mutate({ kind: "task.column.set", taskId: "1", kanbanColumn: "Done" }, "first-wins");
        await expect(
            second.mutate({ kind: "task.column.set", taskId: "1", kanbanColumn: "Review" }, "stale-loses"),
        ).rejects.toBeInstanceOf(PlansSequencerConflictError);
        expect(first.revision).toBe(1);
        expect(second.tasks[0].kanbanColumn).toBe("Done");
        const call = backend.calls.find((entry) => requestUrl(entry.input).endsWith("/mutate"));
        const mutation = JSON.parse(requestBody(call?.init));
        expect(mutation).toMatchObject({
            requestId: "first-wins",
            expectedRevision: 0,
            sessionId: "user-a",
            roomId: "!room:test",
        });
        expect(new Headers(call?.init?.headers).get("X-CSRF-Token")).toBe("csrf");
    });

    it("deduplicates completed and concurrent duplicate requestIds as no-ops", async () => {
        const backend = server();
        const client = adapter(backend.fetcher);
        await client.load();
        const mutation = { kind: "task.column.set", taskId: "1", kanbanColumn: "Done" } as const;
        const [one, two] = await Promise.all([client.mutate(mutation, "same"), client.mutate(mutation, "same")]);
        const three = await client.mutate(mutation, "same");
        expect(one).toBe(two);
        expect(three).toEqual(one);
        expect(backend.getState().revision).toBe(1);
        expect(backend.calls.filter((call) => requestUrl(call.input).endsWith("/mutate"))).toHaveLength(1);
    });

    it("replays an old requestId with the current state after a later revision", async () => {
        const backend = server();
        const client = adapter(backend.fetcher);
        await client.load();
        await client.mutate({ kind: "plan.create", planId: "plan-1", name: "Migration" }, "create-plan");
        await client.mutate({ kind: "plan.status.set", planId: "plan-1", status: "active" }, "activate-plan");
        const replay = await client.mutate({ kind: "plan.create", planId: "plan-1", name: "Migration" }, "create-plan");
        expect(replay).toEqual({
            tasks: [base],
            plans: [{ id: "plan-1", name: "Migration", status: "active" }],
            revision: 2,
        });
        expect(backend.calls.filter((call) => requestUrl(call.input).endsWith("/mutate"))).toHaveLength(2);
    });

    it("bounds completed request IDs to the 100 most recent mutations", async () => {
        const backend = server();
        const client = adapter(backend.fetcher);
        await client.load();
        for (let i = 0; i < 101; i++) {
            await client.mutate({ kind: "plan.create", planId: `plan-${i}`, name: `Plan ${i}` }, `request-${i}`);
        }
        expect((client as unknown as { completed: Set<string> }).completed.size).toBe(100);
        expect((client as unknown as { completed: Set<string> }).completed.has("request-0")).toBe(false);
        expect((client as unknown as { completed: Set<string> }).completed.has("request-100")).toBe(true);
    });

    it("rejects both dependency cycles and invalid dates before network access", async () => {
        const backend = server([{ ...base, children: [child] }]);
        const client = adapter(backend.fetcher);
        await client.load();
        const mutations: PlansMutation[] = [
            { kind: "task.parent.set", taskId: "1", parentId: "2" },
            { kind: "task.dates.set", taskId: "1", start: "2026-02-01", end: "2026-01-01" },
            { kind: "task.dates.set", taskId: "1", start: "2026-02-30", end: "2026-03-01" },
        ];
        for (const mutation of mutations) await expect(client.mutate(mutation)).rejects.toThrow();
        expect(backend.calls.filter((call) => requestUrl(call.input).endsWith("/mutate"))).toHaveLength(0);
        expect(client.tasks).toEqual([{ ...base, children: [child] }]);
    });

    it("persists Plans lifecycle mutations", async () => {
        const backend = server();
        const client = adapter(backend.fetcher);
        await client.load();
        await client.mutate({ kind: "plan.create", planId: "plan-1", name: "Migration" }, "create-plan");
        await client.mutate({ kind: "plan.status.set", planId: "plan-1", status: "active" }, "activate-plan");
        expect(client.plans).toEqual([{ id: "plan-1", name: "Migration", status: "active" }]);
        expect(client.revision).toBe(2);
    });

    it("reload after restart has task, plan and expectedRevision parity", async () => {
        const backend = server();
        const beforeRestart = adapter(backend.fetcher);
        await beforeRestart.load();
        await beforeRestart.mutate({ kind: "plan.create", planId: "p", name: "Persisted" }, "p-create");
        const restarted = adapter(backend.fetcher, "user-restarted");
        expect(await restarted.load()).toEqual(backend.getState());
        await restarted.mutate({ kind: "task.column.set", taskId: "1", kanbanColumn: "Review" }, "after-restart");
        const request = JSON.parse(requestBody(backend.calls.at(-1)?.init));
        expect(request.expectedRevision).toBe(1);
        await expect(restarted.load()).resolves.toEqual({
            tasks: [{ ...base, kanbanColumn: "Review" }],
            plans: [{ id: "p", name: "Persisted", status: "proposed" }],
            revision: 2,
        });
    });

    it("keeps confirmed state unchanged on transport, server and malformed response failures", async () => {
        for (const failure of [
            Promise.reject(new Error("offline")),
            Promise.resolve(response(500, {})),
            Promise.resolve(response(200, { nope: true })),
        ]) {
            const client = new PlansSequencerAdapter({
                fetcher: () => failure,
                csrfToken: "c",
                roomId: "r",
                sessionId: "s",
            });
            await expect(client.mutate({ kind: "plan.create", planId: "p", name: "No fallback" })).rejects.toThrow();
            expect(client).toMatchObject({ tasks: [], plans: [], revision: 0 });
        }
    });

    it.each([
        [401, "load" as const],
        [401, "mutate" as const],
        [403, "load" as const],
        [403, "mutate" as const],
    ])("surfaces only validated upstream details for %i on %s", async (httpStatus, operation) => {
        const detail = {
            code: httpStatus === 401 ? "SESSION_EXPIRED" : "ROOM_FORBIDDEN",
            httpStatus,
            message: httpStatus === 401 ? "Authenticate again." : "Workspace role required.",
            retryable: false,
            internalDebug: "must-not-leak",
        };
        const client = new PlansSequencerAdapter({
            fetcher: async () => response(httpStatus, { error: detail, secret: "must-not-leak" }),
            csrfToken: "c",
            roomId: "r",
            sessionId: "s",
        });
        const request =
            operation === "load" ? client.load() : client.mutate({ kind: "plan.create", planId: "p", name: "P" });
        const failure = await request.catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(PlansSequencerRequestError);
        expect(failure).toMatchObject({ code: detail.code, httpStatus, message: detail.message, retryable: false });
        expect(JSON.stringify(failure)).not.toContain("must-not-leak");
    });

    it("keeps 409 conflicts distinct while surfacing structured upstream details", async () => {
        const client = new PlansSequencerAdapter({
            fetcher: async () =>
                response(409, {
                    error: {
                        code: "REVISION_CONFLICT",
                        httpStatus: 409,
                        message: "Reload the latest revision.",
                        retryable: true,
                    },
                    secret: "must-not-leak",
                }),
            csrfToken: "c",
            roomId: "r",
            sessionId: "s",
        });
        const failure = await client
            .mutate({ kind: "plan.create", planId: "p", name: "P" })
            .catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(PlansSequencerConflictError);
        expect(failure).toMatchObject({
            code: "REVISION_CONFLICT",
            httpStatus: 409,
            message: "Reload the latest revision.",
            retryable: true,
        });
        expect(JSON.stringify(failure)).not.toContain("must-not-leak");
    });

    it.each([
        { error: { code: "INTERNAL", httpStatus: 500, message: "bad\nsecret-control", retryable: false } },
        { error: { code: "INTERNAL", httpStatus: 500, message: "x".repeat(241), retryable: false } },
        { rawBody: "unstructured-sensitive-detail" },
    ])("falls back without exposing malformed upstream body data", async (payload) => {
        const client = new PlansSequencerAdapter({
            fetcher: async () => response(500, payload),
            csrfToken: "c",
            roomId: "r",
            sessionId: "s",
        });
        const failure = await client
            .mutate({ kind: "plan.create", planId: "p", name: "P" })
            .catch((error: unknown) => error);
        expect(failure).toMatchObject({ code: "REQUEST_FAILED", httpStatus: 500 });
        expect((failure as Error).message).toBe("The plan could not be saved. Your change was not confirmed.");
        expect(JSON.stringify(failure)).not.toContain("sensitive");
    });

    it.each([
        "javascript:alert(1)",
        "data:text/plain,plans",
        "file:///tmp/plans",
        "ftp://plans.invalid",
        "//plans.invalid",
        "not a url",
        "https://user:pass@plans.invalid",
        "https://plans.invalid/root/",
        "https://plans.invalid/?next=/state",
        "/\\plans.invalid",
        "/plans#fragment",
    ])("rejects unsafe or ambiguous endpoint base URL %s before network access", (baseUrl) => {
        expect(() => new PlansSequencerAdapter({ baseUrl, csrfToken: "c", roomId: "r", sessionId: "s" })).toThrow(
            "plans endpoint URL configuration is invalid",
        );
    });

    it.each([
        [`${location.origin}/root/`, `${location.origin}/root/api/plans/v1/state`],
        [location.origin, `${location.origin}/api/plans/v1/state`],
        ["/workspace/", "/workspace/api/plans/v1/state"],
    ])("allows only normalized HTTP(S) or root-relative endpoint %s", async (baseUrl, expected) => {
        const backend = server();
        const client = new PlansSequencerAdapter({
            baseUrl,
            fetcher: backend.fetcher,
            csrfToken: "c",
            roomId: "r",
            sessionId: "s",
        });
        await client.load();
        expect(requestUrl(backend.calls[0].input)).toBe(expected);
    });

    it("reads a fresh CSRF token immediately before every request", async () => {
        const backend = server();
        let token = "csrf-load";
        const client = new PlansSequencerAdapter({
            fetcher: backend.fetcher,
            csrfToken: () => token,
            roomId: "r",
            sessionId: "s",
        });
        await client.load();
        token = "csrf-mutation";
        await client.mutate({ kind: "plan.create", planId: "p", name: "Fresh token" }, "fresh-token");
        expect(backend.calls.map((call) => new Headers(call.init?.headers).get("X-CSRF-Token"))).toEqual([
            "csrf-load",
            "csrf-mutation",
        ]);
    });

    it("does not send a request when the fresh CSRF token is absent or cannot be read", async () => {
        for (const csrfToken of [
            () => "",
            () => "   ",
            async () => undefined,
            () => {
                throw new Error("expired");
            },
        ]) {
            let calls = 0;
            const client = new PlansSequencerAdapter({
                fetcher: async () => {
                    calls += 1;
                    return response(200, {});
                },
                csrfToken,
                roomId: "r",
                sessionId: "s",
            });
            await expect(client.load()).rejects.toThrow();
            expect(calls).toBe(0);
        }
    });

    it("validates mutations before reading a token or starting a request", async () => {
        let tokenReads = 0;
        let calls = 0;
        const client = new PlansSequencerAdapter({
            fetcher: async () => {
                calls += 1;
                return response(200, {});
            },
            csrfToken: () => {
                tokenReads += 1;
                return "csrf";
            },
            roomId: "r",
            sessionId: "s",
        });
        await expect(client.mutate({ kind: "plan.create", planId: "p", name: " " })).rejects.toThrow();
        expect(tokenReads).toBe(0);
        expect(calls).toBe(0);
    });
});
