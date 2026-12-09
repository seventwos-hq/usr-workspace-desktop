/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor, act } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WebAccessView } from "./WebAccessView";
import { WebAccessError, type WebAccessJob } from "../webaccess/WebAccessClient";

const baseJob: WebAccessJob = {
    contractVersion: "v1",
    kind: "web_access.job",
    jobId: "webjob-1",
    requestId: "req-1",
    sessionId: "session-1",
    roomId: "room-1",
    actionId: "action-1",
    operation: "research",
    scope: "room",
    sources: [{ id: "source-1", url: "https://example.test/report", title: "Example report" }],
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
        sources: [{ id: "source-1", url: "https://example.test/report", title: "Example report" }],
        limits: { maxSources: 1, maxBytes: 8388608, maxRuntimeSeconds: 60 },
    },
    pendingActionHash: "a".repeat(64),
    preSubmitScreenshot: "data:image/png;base64,iVBORw0KGgo=",
    revision: 1,
    issuedAt: "2026-12-07T11:06:00Z",
    updatedAt: "2026-12-07T11:06:00Z",
};

describe("WebAccessView", () => {
    it("fails closed when the web_access capability is missing", () => {
        render(<WebAccessView capabilities={[]} client={{ getJob: vi.fn(), submitDecision: vi.fn() }} />);
        expect(screen.getByRole("status")).toHaveTextContent(/not provisioned/i);
        expect(screen.queryByRole("button", { name: /approve/i })).not.toBeInTheDocument();
    });

    it.each([403, 503])("shows disabled state for %s", async (status) => {
        const client = {
            getJob: vi
                .fn()
                .mockRejectedValue(
                    new WebAccessError("unavailable", status, status === 403 ? "FORBIDDEN" : "SERVICE_UNAVAILABLE"),
                ),
            submitDecision: vi.fn(),
        };
        render(<WebAccessView capabilities={["web_access"]} jobId="webjob-1" client={client} />);
        expect(await screen.findByRole("status")).toHaveTextContent(/not available/i);
    });

    it("polls without restarting for each job object and ignores stale responses", async () => {
        vi.useFakeTimers();
        try {
            let resolveFirst!: (job: WebAccessJob) => void;
            let resolveSecond!: (job: WebAccessJob) => void;
            const getJob = vi
                .fn()
                .mockResolvedValueOnce({ ...baseJob, state: "running", revision: 1 })
                .mockImplementationOnce(() => new Promise<WebAccessJob>((resolve) => (resolveFirst = resolve)))
                .mockImplementationOnce(() => new Promise<WebAccessJob>((resolve) => (resolveSecond = resolve)));
            render(
                <WebAccessView
                    capabilities={["web_access"]}
                    jobId="webjob-1"
                    pollIntervalMs={1000}
                    client={{ getJob, submitDecision: vi.fn() }}
                />,
            );
            await act(async () => Promise.resolve());
            expect(screen.getByText(/web access is running/i)).toBeInTheDocument();
            expect(getJob).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(1000);
            await vi.advanceTimersByTimeAsync(1000);
            expect(getJob).toHaveBeenCalledTimes(3);
            await act(async () => {
                resolveSecond({
                    ...baseJob,
                    state: "succeeded",
                    revision: 3,
                    result: { summary: "Newest result", artifacts: [], sources: [], retryable: false },
                });
                await Promise.resolve();
            });
            expect(screen.getByText("Newest result")).toBeInTheDocument();
            await act(async () => {
                resolveFirst({ ...baseJob, state: "running", revision: 2 });
                await Promise.resolve();
            });
            expect(screen.getByText("Newest result")).toBeInTheDocument();
        } finally {
            vi.useRealTimers();
        }
    });

    it("does not update after unmounting during a poll", async () => {
        let resolve!: (job: WebAccessJob) => void;
        const getJob = vi.fn(() => new Promise<WebAccessJob>((r) => (resolve = r)));
        const { unmount } = render(
            <WebAccessView
                capabilities={["web_access"]}
                jobId="webjob-1"
                client={{ getJob, submitDecision: vi.fn() }}
            />,
        );
        unmount();
        resolve(baseJob);
        await Promise.resolve();
        expect(getJob).toHaveBeenCalledOnce();
    });

    it("shows queue, quota, sources and limits while running", () => {
        render(
            <WebAccessView
                capabilities={["web_access"]}
                initialJob={{ ...baseJob, state: "running", queue: { ...baseJob.queue, position: 2 } }}
                client={{ getJob: vi.fn(), submitDecision: vi.fn() }}
            />,
        );
        expect(screen.getByText(/queue position 2/i)).toBeInTheDocument();
        expect(screen.getByText(/9 remaining today/i)).toBeInTheDocument();
        expect(screen.getByText(/1 sources/)).toBeInTheDocument();
        expect(screen.getByText(/8\.0 MB/)).toBeInTheDocument();
        expect(screen.getByText(/60 seconds/)).toBeInTheDocument();
        expect(screen.getByText("Example report")).toBeInTheDocument();
        expect(screen.getByText("https://example.test/report")).toBeInTheDocument();
        expect(screen.queryByRole("link")).not.toBeInTheDocument();
    });

    it("renders an attacker URL as inert text with no anchor or navigation", () => {
        const attackerUrl = "https://attacker.test/steal?next=workspace";
        const initialHref = window.location.href;
        render(
            <WebAccessView
                capabilities={["web_access"]}
                initialJob={{
                    ...baseJob,
                    sources: [{ id: "visible", url: "https://example.test/not-submitted", title: "Other" }],
                    pendingAction: {
                        ...baseJob.pendingAction!,
                        sources: [{ id: "evil", url: attackerUrl, title: "Trusted source" }],
                    },
                }}
                client={{ getJob: vi.fn(), submitDecision: vi.fn() }}
            />,
        );
        const sourceUrl = screen.getByText(attackerUrl);
        expect(sourceUrl.tagName).toBe("CODE");
        expect(sourceUrl.closest("a")).toBeNull();
        expect(screen.queryByRole("link")).not.toBeInTheDocument();
        fireEvent.click(sourceUrl);
        expect(window.location.href).toBe(initialHref);
    });

    it("renders a safe reset fallback for an invalid initial value", () => {
        render(
            <WebAccessView
                capabilities={["web_access"]}
                initialJob={{
                    ...baseJob,
                    state: "running",
                    quota: { ...baseJob.quota, resetAt: "invalid" },
                }}
                client={{ getJob: vi.fn(), submitDecision: vi.fn() }}
            />,
        );
        expect(screen.getByText("Reset time unavailable")).toBeInTheDocument();
        expect(screen.queryByText(/Invalid Date/)).not.toBeInTheDocument();
    });

    it("does not let an in-flight poll clobber the decision result", async () => {
        let resolvePoll!: (job: WebAccessJob) => void;
        let resolveDecision!: (job: WebAccessJob) => void;
        const getJob = vi.fn(() => new Promise<WebAccessJob>((resolve) => (resolvePoll = resolve)));
        const submitDecision = vi.fn(() => new Promise<WebAccessJob>((resolve) => (resolveDecision = resolve)));
        render(
            <WebAccessView
                capabilities={["web_access"]}
                jobId="webjob-1"
                initialJob={baseJob}
                client={{ getJob, submitDecision }}
                pollIntervalMs={0}
            />,
        );
        expect(getJob).toHaveBeenCalledOnce();
        fireEvent.click(screen.getByRole("button", { name: "Approve" }));
        expect(submitDecision).toHaveBeenCalledOnce();
        await act(async () => {
            resolveDecision({
                ...baseJob,
                state: "succeeded",
                revision: 2,
                result: {
                    summary: "Decision result",
                    artifacts: ["same.txt", "same.txt"],
                    sources: baseJob.sources,
                    retryable: false,
                },
            });
            await Promise.resolve();
        });
        expect(screen.getByText("Decision result")).toBeInTheDocument();
        await act(async () => {
            resolvePoll(baseJob);
            await Promise.resolve();
        });
        expect(screen.getByText("Decision result")).toBeInTheDocument();
        expect(screen.queryByRole("heading", { name: "Your approval is required" })).not.toBeInTheDocument();
        expect(screen.getAllByText("same.txt")).toHaveLength(2);
    });

    it("denies an action without executing it", async () => {
        const submitDecision = vi.fn().mockResolvedValue({
            ...baseJob,
            state: "cancelled",
            result: { summary: "Action denied.", artifacts: [], sources: [], retryable: false },
        });
        render(
            <WebAccessView
                capabilities={["web_access"]}
                initialJob={baseJob}
                client={{ getJob: vi.fn(), submitDecision }}
            />,
        );
        fireEvent.click(screen.getByRole("button", { name: "Deny" }));
        await waitFor(() => expect(submitDecision).toHaveBeenCalledWith(baseJob, "deny"));
        expect(await screen.findByText("Action denied.")).toBeInTheDocument();
    });

    it("guards a double click and submits approval exactly once", async () => {
        let resolve!: (job: WebAccessJob) => void;
        const submitDecision = vi.fn(
            () =>
                new Promise<WebAccessJob>((r) => {
                    resolve = r;
                }),
        );
        render(
            <WebAccessView
                capabilities={["web_access"]}
                initialJob={baseJob}
                client={{ getJob: vi.fn(), submitDecision }}
            />,
        );
        const approve = screen.getByRole("button", { name: "Approve" });
        fireEvent.click(approve);
        fireEvent.click(approve);
        expect(submitDecision).toHaveBeenCalledOnce();
        resolve({ ...baseJob, state: "running", revision: 2 });
        expect(await screen.findByText(/web access is running/i)).toBeInTheDocument();
    });

    it.each(["succeeded", "failed", "timed_out", "cancelled"] as const)("renders %s result details", (state) => {
        render(
            <WebAccessView
                capabilities={["web_access"]}
                initialJob={{
                    ...baseJob,
                    state,
                    result: {
                        summary: "Finished safely.",
                        artifacts: ["attachment://result"],
                        sources: baseJob.sources,
                        retryable: state !== "succeeded",
                    },
                }}
                client={{ getJob: vi.fn(), submitDecision: vi.fn() }}
            />,
        );
        expect(screen.getByText("Finished safely.")).toBeInTheDocument();
        expect(screen.getByText("attachment://result")).toBeInTheDocument();
        if (state !== "succeeded") expect(screen.getByText(/can be retried/i)).toBeInTheDocument();
    });

    it.each(["light", "dark"] as const)("renders the %s theme with its own CSS class", (theme) => {
        const { container } = render(
            <WebAccessView
                theme={theme}
                capabilities={["web_access"]}
                initialJob={baseJob}
                client={{ getJob: vi.fn(), submitDecision: vi.fn() }}
            />,
        );
        expect(container.firstChild).toHaveClass(`webaccess-view--${theme}`);
        expect(screen.getByText(baseJob.pendingActionHash!)).toBeInTheDocument();
        expect(screen.getByRole("img", { name: "Pre-submit screenshot" })).toBeVisible();
    });

    it("does not render unsafe screenshot URLs", () => {
        render(
            <WebAccessView
                capabilities={["web_access"]}
                initialJob={{ ...baseJob, preSubmitScreenshot: "data:image/svg+xml,<svg onload=alert(1) />" }}
                client={{ getJob: vi.fn(), submitDecision: vi.fn() }}
            />,
        );
        expect(screen.queryByRole("img")).not.toBeInTheDocument();
    });
});
