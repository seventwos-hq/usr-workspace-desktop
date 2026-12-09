/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";
import { WebAccessClient, type WebAccessJob } from "./WebAccessClient";

const job: WebAccessJob = {
    contractVersion: "v1",
    kind: "web_access.job",
    jobId: "webjob-1",
    requestId: "req-1",
    sessionId: "session-1",
    roomId: "room-1",
    actionId: "action-1",
    operation: "research",
    scope: "room",
    sources: [{ id: "source-1", url: "https://example.test/article", title: "Example" }],
    limits: { maxSources: 1, maxBytes: 8388608, maxRuntimeSeconds: 60 },
    state: "waiting_approval",
    queue: { position: 0, queuedAt: "2026-12-07T11:06:00Z" },
    quota: { remainingToday: 9, resetAt: "2026-12-08T00:00:00Z" },
    pendingAction: {
        contractVersion: "v1",
        kind: "web_access.pending_action",
        jobId: "webjob-1",
        requestId: "req-1",
        sessionId: "session-1",
        roomId: "room-1",
        actionId: "action-1",
        operation: "research",
        scope: "room",
        sources: [{ id: "source-1", url: "https://example.test/article", title: "Example" }],
        limits: { maxSources: 1, maxBytes: 8388608, maxRuntimeSeconds: 60 },
    },
    pendingActionHash: "a".repeat(64),
    preSubmitScreenshot: "data:image/png;base64,iVBORw0KGgo=",
    revision: 1,
    issuedAt: "2026-12-07T11:06:00Z",
    updatedAt: "2026-12-07T11:06:00Z",
};
const response = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const errorEnvelope = (status: number, code: string, retryable: boolean) => ({
    error: { code, httpStatus: status, message: code, retryable },
});

describe("WebAccessClient", () => {
    it("creates jobs only through the broker endpoint with CSRF", async () => {
        const fetcher = vi.fn().mockResolvedValue(response(job));
        const client = new WebAccessClient({ fetcher, csrfToken: "csrf-token" });
        const request = {
            contractVersion: "v1" as const,
            kind: "web_access.job.create.request" as const,
            requestId: "req-1",
            sessionId: "session-1",
            roomId: "room-1",
            actionId: "action-1",
            operation: "research",
            scope: "room" as const,
            sources: job.sources,
            limits: job.limits,
        };
        await expect(client.createJob(request)).resolves.toEqual(job);
        expect(fetcher).toHaveBeenCalledWith(
            "/api/webaccess/v1/jobs",
            expect.objectContaining({ method: "POST", credentials: "include" }),
        );
        const init = fetcher.mock.calls[0][1] as RequestInit;
        expect(new Headers(init.headers).get("X-CSRF-Token")).toBe("csrf-token");
        expect(JSON.parse(init.body as string)).toEqual(request);
    });

    it.each(["javascript:alert(1)", "data:text/html,hello"])("rejects unsafe source URL %s", async (url) => {
        const fetcher = vi.fn();
        const client = new WebAccessClient({ fetcher, csrfToken: "csrf-token" });
        fetcher.mockResolvedValue(response({ ...job, sources: [{ id: "unsafe", url }] }));
        await expect(client.getJob(job.jobId)).rejects.toMatchObject({ status: 502 });
    });

    it("polls jobs and submits a bounded decision with all approval fields", async () => {
        const fetcher = vi.fn().mockResolvedValueOnce(response(job)).mockResolvedValueOnce(response(job));
        const client = new WebAccessClient({ fetcher, csrfToken: "csrf-token" });
        await expect(client.getJob(job.jobId)).resolves.toEqual(job);
        await client.submitDecision(job, "approve");
        expect(fetcher.mock.calls[0][0]).toBe("/api/webaccess/v1/jobs/webjob-1");
        expect(fetcher.mock.calls[1][0]).toBe("/api/webaccess/v1/jobs/webjob-1/decision");
        const decisionRequest = JSON.parse((fetcher.mock.calls[1][1] as RequestInit).body as string);
        expect(decisionRequest).toEqual({
            contractVersion: "v1",
            kind: "web_access.decision.request",
            jobId: "webjob-1",
            decision: "approve",
            requestId: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
            expectedRevision: 1,
            actionHash: "a".repeat(64),
            url: "https://example.test/article",
        });
        expect(decisionRequest.requestId).not.toBe(job.requestId);
    });

    it("rejects ambiguous pending actions before sending a decision", async () => {
        const fetcher = vi.fn();
        const client = new WebAccessClient({ fetcher, csrfToken: "csrf-token" });
        const ambiguous = {
            ...job,
            pendingAction: {
                ...job.pendingAction!,
                sources: [...job.pendingAction!.sources, { id: "source-2", url: "https://example.test/other" }],
            },
        };

        expect(() => client.submitDecision(ambiguous, "approve")).toThrowError(
            expect.objectContaining({ status: 422, code: "VALIDATION_FAILED" }),
        );
        expect(fetcher).not.toHaveBeenCalled();
    });

    it("rejects a decision when visible and pending sources differ", () => {
        const fetcher = vi.fn();
        const client = new WebAccessClient({ fetcher, csrfToken: "csrf-token" });
        const mismatched = {
            ...job,
            sources: [{ id: "visible", url: "https://example.test/visible" }],
        };
        expect(() => client.submitDecision(mismatched, "approve")).toThrowError(
            expect.objectContaining({ status: 422, code: "VALIDATION_FAILED" }),
        );
        expect(fetcher).not.toHaveBeenCalled();
    });

    it("reuses a stable request id when retrying the same decision", async () => {
        const fetcher = vi.fn().mockResolvedValue(response(errorEnvelope(503, "SERVICE_UNAVAILABLE", true), 503));
        const client = new WebAccessClient({ fetcher, csrfToken: "csrf-token" });

        await expect(client.submitDecision(job, "approve")).rejects.toMatchObject({ status: 503 });
        await expect(client.submitDecision(job, "approve")).rejects.toMatchObject({ status: 503 });
        const first = JSON.parse((fetcher.mock.calls[0][1] as RequestInit).body as string);
        const retry = JSON.parse((fetcher.mock.calls[1][1] as RequestInit).body as string);
        expect(retry.requestId).toBe(first.requestId);

        await expect(client.submitDecision({ ...job, revision: 2 }, "approve")).rejects.toMatchObject({ status: 503 });
        const changedRevision = JSON.parse((fetcher.mock.calls[2][1] as RequestInit).body as string);
        expect(changedRevision.requestId).not.toBe(first.requestId);
    });

    it.each([
        [401, "UNAUTHENTICATED", false, /sign in/i],
        [403, "FORBIDDEN", false, /not available/i],
        [429, "RATE_LIMITED", true, /daily limit|too many/i],
        [503, "SERVICE_UNAVAILABLE", true, /not available/i],
    ])("preserves the %s broker error envelope", async (status, code, retryable, message) => {
        const fetcher = vi.fn().mockResolvedValue(response(errorEnvelope(status, code, retryable), status));
        const client = new WebAccessClient({ fetcher, csrfToken: "csrf" });
        await expect(client.getJob("job-1")).rejects.toMatchObject({
            status,
            code,
            retryable,
            message: expect.stringMatching(message),
        });
    });

    it("uses Web Crypto randomness when randomUUID is unavailable", async () => {
        const getRandomValues = vi.fn((bytes: Uint8Array) => {
            bytes.forEach((_, index) => (bytes[index] = index));
            return bytes;
        });
        vi.stubGlobal("crypto", { getRandomValues });
        try {
            const fetcher = vi.fn().mockResolvedValue(response(job));
            const client = new WebAccessClient({ fetcher, csrfToken: "csrf" });
            await expect(client.submitDecision(job, "approve")).resolves.toEqual(job);
            const request = JSON.parse((fetcher.mock.calls[0][1] as RequestInit).body as string);
            expect(getRandomValues).toHaveBeenCalledOnce();
            expect(request.requestId).toBe("01010203-0405-4607-8809-0a0b0c0d0e0f");
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("creates a valid decision request id without browser crypto", async () => {
        vi.stubGlobal("crypto", undefined);
        try {
            const fetcher = vi.fn().mockResolvedValue(response(job));
            const client = new WebAccessClient({ fetcher, csrfToken: "csrf" });
            await expect(client.submitDecision(job, "approve")).resolves.toEqual(job);
            const request = JSON.parse((fetcher.mock.calls[0][1] as RequestInit).body as string);
            expect(request.requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("maps a malformed source URL to an invalid upstream response", async () => {
        const fetcher = vi
            .fn()
            .mockResolvedValue(response({ ...job, sources: [{ id: "malformed", url: "http://[" }] }));
        const client = new WebAccessClient({ fetcher, csrfToken: "csrf" });
        await expect(client.getJob(job.jobId)).rejects.toMatchObject({
            name: "WebAccessError",
            status: 502,
            code: "UPSTREAM_FAILED",
        });
    });

    it.each([
        "https://attacker.test/api",
        "//attacker.test/api",
        "/\\attacker.test/api",
        "api/webaccess/v1",
        "javascript:alert(1)",
    ])("rejects non-same-origin baseUrl %s before CSRF or fetch", (baseUrl) => {
        const fetcher = vi.fn();
        const csrfToken = vi.fn();
        expect(() => new WebAccessClient({ baseUrl, fetcher, csrfToken })).toThrow(/same-origin absolute path/);
        expect(fetcher).not.toHaveBeenCalled();
        expect(csrfToken).not.toHaveBeenCalled();
    });

    it("accepts a same-origin path and preserves credentials on that path", async () => {
        const fetcher = vi.fn().mockResolvedValue(response(job));
        const client = new WebAccessClient({ baseUrl: "/custom/webaccess/", fetcher, csrfToken: "csrf" });
        await client.getJob(job.jobId);
        expect(fetcher).toHaveBeenCalledWith(
            "/custom/webaccess/jobs/webjob-1",
            expect.objectContaining({ credentials: "include" }),
        );
    });

    it("rejects multi-source job, pending action and result payloads", async () => {
        const extraSource = { id: "source-2", url: "https://example.test/other" };
        const payloads = [
            { ...job, sources: [...job.sources, extraSource] },
            { ...job, pendingAction: { ...job.pendingAction!, sources: [...job.sources, extraSource] } },
            {
                ...job,
                result: {
                    summary: "ambiguous",
                    artifacts: [],
                    sources: [...job.sources, extraSource],
                    retryable: false,
                },
            },
        ];
        for (const payload of payloads) {
            const fetcher = vi.fn().mockResolvedValue(response(payload));
            const client = new WebAccessClient({ fetcher });
            await expect(client.getJob(job.jobId)).rejects.toMatchObject({ status: 502 });
        }
    });

    it("rejects unsafe screenshot URLs and accepts safe image URLs", async () => {
        for (const preSubmitScreenshot of [
            "javascript:alert(1)",
            "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
            "attachment://preview-1",
        ]) {
            const fetcher = vi.fn().mockResolvedValue(response({ ...job, preSubmitScreenshot }));
            await expect(new WebAccessClient({ fetcher }).getJob(job.jobId)).rejects.toMatchObject({ status: 502 });
        }
        for (const preSubmitScreenshot of ["https://example.test/preview.png", job.preSubmitScreenshot!]) {
            const fetcher = vi.fn().mockResolvedValue(response({ ...job, preSubmitScreenshot }));
            await expect(new WebAccessClient({ fetcher }).getJob(job.jobId)).resolves.toEqual({
                ...job,
                preSubmitScreenshot,
            });
        }
    });

    it("rejects an invalid quota reset datetime", async () => {
        const fetcher = vi.fn().mockResolvedValue(response({ ...job, quota: { ...job.quota, resetAt: "not-a-date" } }));
        const client = new WebAccessClient({ fetcher });
        await expect(client.getJob(job.jobId)).rejects.toMatchObject({ status: 502 });
    });

    it("bounds retained decision request ids during sustained use", async () => {
        const fetcher = vi.fn().mockImplementation(() => Promise.resolve(response(job)));
        const client = new WebAccessClient({ fetcher, csrfToken: "csrf" });
        for (let revision = 1; revision <= 300; revision++) {
            await client.submitDecision({ ...job, revision }, "approve");
        }
        const requestIds = (client as unknown as { requestIds: Map<string, string> }).requestIds;
        expect(requestIds.size).toBe(256);

        await client.submitDecision({ ...job, revision: 300 }, "approve");
        const requests = fetcher.mock.calls.map((call) => JSON.parse((call[1] as RequestInit).body as string));
        expect(requests[300].requestId).toBe(requests[299].requestId);
    });

    it("turns network timeouts into a retryable broker error", async () => {
        vi.useFakeTimers();
        try {
            const fetcher = vi.fn(
                (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
                    new Promise((_resolve, reject) => {
                        init?.signal?.addEventListener("abort", () =>
                            reject(new DOMException("Aborted", "AbortError")),
                        );
                    }),
            );
            const client = new WebAccessClient({ fetcher, csrfToken: "csrf", timeoutMs: 10 });
            const request = client.getJob("job-1");
            const rejection = request.catch((error: unknown) => error);
            await vi.advanceTimersByTimeAsync(10);
            await expect(rejection).resolves.toMatchObject({
                status: 504,
                code: "UPSTREAM_TIMEOUT",
                retryable: true,
            });
        } finally {
            vi.useRealTimers();
        }
    });
});
