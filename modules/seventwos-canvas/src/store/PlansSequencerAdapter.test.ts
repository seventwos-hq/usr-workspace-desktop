/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it } from "vitest";
import {
    PlansSequencerAdapter,
    PlansSequencerConflictError,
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
        expect(three).toBe(one);
        expect(backend.getState().revision).toBe(1);
        expect(backend.calls.filter((call) => requestUrl(call.input).endsWith("/mutate"))).toHaveLength(1);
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

    it("rejects scheme-relative and non-http baseUrl values instead of sending credentialed requests", () => {
        for (const baseUrl of ["//evil.test", "javascript:alert(1)", "https://user:pw@evil.test", "ftp://evil.test"]) {
            expect(
                () =>
                    new PlansSequencerAdapter({
                        fetcher: () => Promise.resolve(response(200, {})),
                        csrfToken: "c",
                        roomId: "r",
                        sessionId: "s",
                        baseUrl,
                    }),
            ).toThrow();
        }
    });

    it("normalizes an absolute http(s) baseUrl to its origin and never sends requests cross-origin", async () => {
        const backend = server();
        const client = new PlansSequencerAdapter({
            fetcher: backend.fetcher,
            csrfToken: "csrf",
            roomId: "!room:test",
            sessionId: "s",
            baseUrl: "https://workspace.test/",
        });
        await client.load();
        expect(requestUrl(backend.calls[0].input)).toBe("https://workspace.test/api/plans/v1/state");
    });

    it("resolves the CSRF token per request so rotated tokens are honoured", async () => {
        const backend = server();
        let token = "first";
        const client = new PlansSequencerAdapter({
            fetcher: backend.fetcher,
            csrfToken: () => token,
            roomId: "!room:test",
            sessionId: "s",
        });
        await client.load();
        expect(new Headers(backend.calls[0].init?.headers).get("X-CSRF-Token")).toBe("first");
        token = "rotated";
        await client.mutate({ kind: "task.column.set", taskId: "1", kanbanColumn: "Done" }, "after-rotate");
        const rotateCall = backend.calls.find((entry) => requestUrl(entry.input).endsWith("/mutate"));
        expect(new Headers(rotateCall?.init?.headers).get("X-CSRF-Token")).toBe("rotated");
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
});
