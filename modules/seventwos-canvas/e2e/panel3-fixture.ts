/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { createRoot, type Root } from "react-dom/client";
import SeventwosCanvasModule from "../src";
import { Panel3SessionClient, type WorkspaceContext } from "../src/session/Panel3SessionClient";

const requests: string[] = [];
const exchange = {
    contractVersion: "v1",
    kind: "session.exchange.result",
    requestId: "proof-exchange",
    sessionId: "session-proof",
    csrfToken: "csrf-proof",
    expiresAt: "2030-01-01T00:00:00Z",
    cookie: { name: "s2_session", secure: true, httpOnly: true, sameSite: "Strict", path: "/", maxAgeSeconds: 28800 },
};
const context: WorkspaceContext = {
    contractVersion: "v1",
    kind: "workspace.context",
    requestId: "proof-context",
    sessionId: "session-proof",
    roomId: "!proof:test",
    tier: new URLSearchParams(location.search).get("tier") === "enterprise" ? "enterprise" : "small",
    user: { id: "@proof:test", displayName: "Proof" },
    roles: ["editor"],
    capabilities: [
        "panel3.plans",
        "panel3.overview",
        "panel3.kanban",
        "panel3.gantt",
        "panel3.files_memory",
        "panel3.modeling",
    ],
    privacyLabel: "Private workspace",
    session: { expiresAt: "2030-01-01T00:00:00Z", revoked: false },
    revision: 1,
    csrf: { header: "X-CSRF-Token", tokenSource: "context_result", token: "csrf-context" },
};
const plans = {
    contractVersion: "v1",
    kind: "plans.mutation.result",
    requestId: "proof-plans",
    tasks: [],
    plans: [{ id: "proof-plan", name: "Proof plan", status: "active" }],
    revision: 1,
};
const fetcher = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    requests.push(`${init?.method ?? "GET"} ${url} ${new Headers(init?.headers).get("X-CSRF-Token") ?? ""}`);
    const body = url.includes("exchange") ? exchange : url.includes("/api/plans/v1/state") ? plans : context;
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
};
const host = document.querySelector<HTMLElement>("#root")!;
const api = {
    rootNode: host,
    createRoot: (mount: Element): Root => createRoot(mount),
    client: {
        getAccessToken: () => "matrix-proof",
        getHomeserverUrl: () => window.location.origin,
        getCurrentRoomId: () => "!proof:test",
    },
};
Object.assign(window, { panel3ProofRequests: requests });
window.fetch = fetcher;
const module = new SeventwosCanvasModule(api as never, (options) => new Panel3SessionClient({ ...options, fetcher }));
await module.load();
