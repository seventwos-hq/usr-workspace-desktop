/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { WebAccessView } from "../src/components/WebAccessView";
import { WebAccessClient, type WebAccessDecision, type WebAccessJob } from "../src/webaccess/WebAccessClient";
import "../src/webaccess/webaccess.css";

const fixtureModes = ["disabled", "approval", "deny", "hostile"] as const;
type FixtureMode = (typeof fixtureModes)[number];
const params = new URLSearchParams(location.search);
const requestedMode = params.get("state") as FixtureMode;
const mode: FixtureMode = fixtureModes.includes(requestedMode) ? requestedMode : "approval";
const theme = params.get("theme") === "dark" ? "dark" : "light";
const timestamp = "2026-02-14T12:00:00.000Z";
const sourceUrl =
    mode === "hostile" ? "https://attacker.test/steal?next=workspace" : "https://example.com/launch-notes";
const pendingAction = {
    contractVersion: "v1" as const,
    kind: "web_access.pending_action" as const,
    jobId: "job-proof-001",
    requestId: "request-proof-001",
    sessionId: "session-proof-001",
    roomId: "room-proof-001",
    actionId: "action-proof-001",
    operation: "Summarise the public launch notes and release status",
    scope: "workspace" as const,
    sources: [{ id: "launch-notes", url: sourceUrl, title: "Launch notes" }],
    limits: { maxSources: 1, maxBytes: 2097152, maxRuntimeSeconds: 45 },
};
const waitingJob: WebAccessJob = {
    ...pendingAction,
    kind: "web_access.job",
    state: "waiting_approval",
    queue: { position: 0, queuedAt: timestamp },
    quota: { remainingToday: 8, resetAt: "2026-02-15T00:00:00.000Z" },
    pendingAction,
    pendingActionHash: "a".repeat(64),
    preSubmitScreenshot:
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    revision: 1,
    issuedAt: timestamp,
    updatedAt: timestamp,
};

function Fixture(): React.ReactNode {
    const [currentJob, setCurrentJob] = useState(waitingJob);
    const [decisions, setDecisions] = useState(0);
    const [executions, setExecutions] = useState(0);
    const [lastDecision, setLastDecision] = useState<WebAccessDecision | "none">("none");
    useEffect(() => {
        document.documentElement.style.colorScheme = theme;
        document.body.style.margin = "0";
        document.body.style.background = theme === "dark" ? "#15171b" : "#fffdfb";
    }, []);
    const client = new WebAccessClient({
        baseUrl: "/api/webaccess/v1",
        csrfToken: "proof-csrf",
        fetcher: async (input, init) => {
            const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
            if (init?.method !== "POST" || !url.endsWith("/decision") || typeof init.body !== "string") {
                return new Response(JSON.stringify(currentJob), {
                    status: 200,
                    headers: { "Content-Type": "application/json" },
                });
            }
            const request = JSON.parse(init.body) as {
                decision: WebAccessDecision;
                expectedRevision: number;
                actionHash: string;
                url: string;
            };
            if (
                request.expectedRevision !== currentJob.revision ||
                request.actionHash !== currentJob.pendingActionHash ||
                request.url !== currentJob.pendingAction?.sources[0].url
            ) {
                return new Response("revision or action mismatch", { status: 409 });
            }
            setDecisions((count) => count + 1);
            setLastDecision(request.decision);
            const nextJob: WebAccessJob = {
                ...currentJob,
                state: request.decision === "approve" ? "succeeded" : "cancelled",
                revision: currentJob.revision + 1,
                updatedAt: timestamp,
                result:
                    request.decision === "approve"
                        ? {
                              summary: "Reviewed the approved public source.",
                              artifacts: ["launch-summary.md"],
                              sources: currentJob.sources,
                              retryable: false,
                          }
                        : undefined,
            };
            if (request.decision === "approve") setExecutions((count) => count + 1);
            setCurrentJob(nextJob);
            return new Response(JSON.stringify(nextJob), {
                status: 200,
                headers: { "Content-Type": "application/json" },
            });
        },
    });
    return (
        <main data-testid="fixture">
            <output data-testid="decision-count">{decisions}</output>
            <output data-testid="execution-count">{executions}</output>
            <output data-testid="last-decision">{lastDecision}</output>
            <WebAccessView
                capabilities={mode === "disabled" ? [] : ["web_access"]}
                initialJob={currentJob}
                client={client}
                pollIntervalMs={60000}
                theme={theme}
            />
        </main>
    );
}

createRoot(document.querySelector("#root")!).render(<Fixture />);
