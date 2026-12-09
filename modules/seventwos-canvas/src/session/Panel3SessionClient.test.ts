/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";
import { Panel3SessionClient, Panel3SessionError } from "./Panel3SessionClient";

const exchange = {
    contractVersion: "v1", kind: "session.exchange.result", requestId: "req-1", sessionId: "session-1",
    csrfToken: "csrf-1", expiresAt: "2030-01-01T00:00:00Z",
    cookie: { name: "s2_session", secure: true, httpOnly: true, sameSite: "Strict", path: "/", maxAgeSeconds: 60 },
};
const context = {
    contractVersion: "v1", kind: "workspace.context", requestId: "req-2", sessionId: "session-1", roomId: "!room:test",
    tier: "small", user: { id: "@user:test", displayName: "User" }, roles: ["editor"], capabilities: ["panel3.overview"],
    privacyLabel: "Private workspace", session: { expiresAt: "2030-01-01T00:00:00Z", revoked: false }, revision: 1,
    csrf: { header: "X-CSRF-Token", tokenSource: "context_result", token: "csrf-2" },
};
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("Panel3SessionClient", () => {
    it("exchanges a Matrix token with credentials and loads room context using CSRF", async () => {
        const fetcher = vi.fn().mockResolvedValueOnce(response(exchange)).mockResolvedValueOnce(response(context));
        const client = new Panel3SessionClient({ fetcher, clientVersion: "1.2.3", getMatrixAccessToken: () => "matrix-token" });
        await client.login({ homeserver: "https://matrix.test" });
        await expect(client.loadContext("!room:test")).resolves.toEqual(context);
        expect(fetcher).toHaveBeenNthCalledWith(1, "/api/session/v1/exchange", expect.objectContaining({ method: "POST", credentials: "include" }));
        expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ kind: "session.exchange.request", matrixAccessToken: "matrix-token", homeserver: "https://matrix.test", client: { name: "seventwos-canvas", version: "1.2.3" } });
        expect(fetcher.mock.calls[1][1].headers.get("X-CSRF-Token")).toBe("csrf-1");
    });
    it.each([
        ["origin-only", "https://host", "https://host/api/session/v1/exchange"],
        ["subpath", "https://host/app/", "https://host/app/api/session/v1/exchange"],
    ])("joins request paths with an %s base URL", async (_label, baseUrl, expectedUrl) => {
        const fetcher = vi.fn().mockResolvedValueOnce(response(exchange));
        const client = new Panel3SessionClient({ baseUrl, fetcher, getMatrixAccessToken: () => "matrix-token" });
        await client.login({ homeserver: "https://matrix.test" });
        expect(fetcher).toHaveBeenCalledWith(expectedUrl, expect.objectContaining({ method: "POST" }));
    });
    it.each([
        ["missing session", { ...context, session: undefined }],
        ["null session", { ...context, session: null }],
        ["missing CSRF token", { ...context, csrf: undefined }],
        ["non-string CSRF token", { ...context, csrf: { ...context.csrf, token: 42 } }],
        ["empty CSRF token", { ...context, csrf: { ...context.csrf, token: "" } }],
    ])("rejects context with %s", async (_label, invalidContext) => {
        const fetcher = vi.fn().mockResolvedValueOnce(response(exchange)).mockResolvedValueOnce(response(invalidContext));
        const client = new Panel3SessionClient({ fetcher, getMatrixAccessToken: () => "matrix-token" });
        await client.login({ homeserver: "https://matrix.test" });
        await expect(client.loadContext("!room:test")).rejects.toThrow("The workspace returned an invalid room context.");
    });
    it("refreshes by exchange and sends CSRF on logout", async () => {
        const refreshed = { ...exchange, requestId: "req-3", sessionId: "session-2", csrfToken: "csrf-3" };
        const fetcher = vi.fn().mockResolvedValueOnce(response(exchange)).mockResolvedValueOnce(response(refreshed)).mockResolvedValueOnce(response(null, 204));
        const client = new Panel3SessionClient({ fetcher, getMatrixAccessToken: () => "matrix-token" });
        await client.login({ homeserver: "https://matrix.test" }); await client.refresh({ homeserver: "https://matrix.test" }); await client.logout(false);
        expect(fetcher.mock.calls[2][1].headers.get("X-CSRF-Token")).toBe("csrf-3");
        expect(JSON.parse(fetcher.mock.calls[2][1].body)).toMatchObject({ kind: "session.logout.request", sessionId: "session-2", revokeAll: false });
    });
    it.each([[401, "UNAUTHENTICATED", "expired"], [403, "FORBIDDEN", "unavailable"], [503, "SERVICE_UNAVAILABLE", "unavailable"], [400, "BAD_REQUEST", "error"]] as const)(
        "maps %s contract failures to %s / %s", async (httpStatus, code, state) => {
            const fetcher = vi.fn().mockResolvedValue(response({ error: { code, httpStatus, message: "Failed", retryable: httpStatus >= 500 } }, httpStatus));
            const client = new Panel3SessionClient({ fetcher, getMatrixAccessToken: () => "matrix-token" });
            const error = await client.login({ homeserver: "https://matrix.test" }).catch((reason) => reason);
            expect(error).toBeInstanceOf(Panel3SessionError); expect(error).toMatchObject({ status: httpStatus, code, state });
        },
    );
});
