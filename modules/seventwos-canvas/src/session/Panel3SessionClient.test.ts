/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";
import { Panel3SessionClient, Panel3SessionError } from "./Panel3SessionClient";

const exchange = {
    contractVersion: "v1",
    kind: "session.exchange.result",
    requestId: "req-1",
    sessionId: "session-1",
    csrfToken: "csrf-1",
    expiresAt: "2030-01-01T00:00:00Z",
    cookie: { name: "s2_session", secure: true, httpOnly: true, sameSite: "Strict", path: "/", maxAgeSeconds: 60 },
};
const context = {
    contractVersion: "v1",
    kind: "workspace.context",
    requestId: "req-2",
    sessionId: "session-1",
    roomId: "!room:test",
    tier: "small",
    user: { id: "@user:test", displayName: "User" },
    roles: ["editor"],
    capabilities: ["panel3.overview"],
    privacyLabel: "Private workspace",
    session: { expiresAt: "2030-01-01T00:00:00Z", revoked: false },
    revision: 1,
    csrf: { header: "X-CSRF-Token", tokenSource: "context_result", token: "csrf-2" },
};
const response = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("Panel3SessionClient", () => {
    it("does not dispatch credentials without an explicit trusted proxy", async () => {
        const fetcher = vi.fn();
        const client = new Panel3SessionClient({
            fetcher,
            getMatrixAccessToken: () => "matrix-token",
        });
        await expect(client.login({ homeserver: "https://attacker.invalid" })).rejects.toMatchObject({
            message: "The workspace endpoint is not trusted.",
        });
        expect(fetcher).not.toHaveBeenCalled();
    });
    it("exchanges a Matrix token with credentials and loads room context using CSRF", async () => {
        const fetcher = vi.fn().mockResolvedValueOnce(response(exchange)).mockResolvedValueOnce(response(context));
        const client = new Panel3SessionClient({
            baseUrl: "/",
            fetcher,
            clientVersion: "1.2.3",
            getMatrixAccessToken: () => "matrix-token",
        });
        await client.login({ homeserver: "https://matrix.test" });
        await expect(client.loadContext("!room:test")).resolves.toEqual(context);
        expect(fetcher).toHaveBeenNthCalledWith(
            1,
            `${location.origin}/api/session/v1/exchange`,
            expect.objectContaining({ method: "POST", credentials: "include" }),
        );
        expect(fetcher).toHaveBeenNthCalledWith(
            2,
            `${location.origin}/api/workspace/v1/context`,
            expect.objectContaining({ method: "POST", credentials: "include" }),
        );
        const body = JSON.parse(fetcher.mock.calls[0][1].body);
        expect(body).toMatchObject({
            kind: "session.exchange.request",
            homeserver: "https://matrix.test",
            client: { name: "seventwos-canvas", version: "1.2.3" },
        });
        expect(body).not.toHaveProperty("matrixAccessToken");
        expect(fetcher.mock.calls[0][1].headers.get("Authorization")).toBe("Bearer matrix-token");
        expect(fetcher.mock.calls[1][1].headers.get("X-CSRF-Token")).toBe("csrf-1");
    });
    it.each(["javascript:alert(1)", "http://matrix.invalid", "https://user@matrix.invalid"])(
        "rejects an untrusted homeserver before exposing a token: %s",
        async (homeserver) => {
            const getMatrixAccessToken = vi.fn(() => "matrix-token");
            const fetcher = vi.fn();
            const client = new Panel3SessionClient({ baseUrl: "/", fetcher, getMatrixAccessToken });
            await expect(client.login({ homeserver })).rejects.toThrow("workspace homeserver is not trusted");
            expect(getMatrixAccessToken).not.toHaveBeenCalled();
            expect(fetcher).not.toHaveBeenCalled();
        },
    );
    it("pins every credentialed request to an explicit same-origin proxy", async () => {
        const fetcher = vi
            .fn()
            .mockResolvedValueOnce(response(exchange))
            .mockResolvedValueOnce(response(context))
            .mockResolvedValueOnce(response(null, 204));
        const client = new Panel3SessionClient({
            baseUrl: `${location.origin}/workspace/`,
            fetcher,
            getMatrixAccessToken: () => "matrix-token",
        });
        await client.login({ homeserver: "https://matrix.test" });
        await client.loadContext("!room:test");
        await client.logout();
        const expected = [
            `${location.origin}/workspace/api/session/v1/exchange`,
            `${location.origin}/workspace/api/workspace/v1/context`,
            `${location.origin}/workspace/api/session/v1/logout`,
        ];
        expect(fetcher.mock.calls.map(([url]) => url)).toEqual(expected);
        expect(fetcher.mock.calls.every(([, init]) => init.credentials === "include")).toBe(true);
    });
    it("uses the browser origin for an explicit root-relative proxy", async () => {
        const fetcher = vi
            .fn()
            .mockResolvedValueOnce(response(exchange))
            .mockResolvedValueOnce(response(context))
            .mockResolvedValueOnce(response(null, 204));
        const client = new Panel3SessionClient({ baseUrl: "/", fetcher, getMatrixAccessToken: () => "matrix-token" });
        await client.login({ homeserver: "https://matrix.test" });
        await client.loadContext("!room:test");
        await client.logout();
        expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
            `${location.origin}/api/session/v1/exchange`,
            `${location.origin}/api/workspace/v1/context`,
            `${location.origin}/api/session/v1/logout`,
        ]);
    });
    it.each(["", " ", "null", "file:///tmp/tokens"])(
        "does not dispatch exchange for an absent or untrusted homeserver: %s",
        async (homeserver) => {
            const getMatrixAccessToken = vi.fn(() => "matrix-token");
            const fetcher = vi.fn();
            const client = new Panel3SessionClient({ baseUrl: "/proxy/", fetcher, getMatrixAccessToken });
            await expect(client.login({ homeserver })).rejects.toThrow("workspace homeserver is not trusted");
            expect(getMatrixAccessToken).not.toHaveBeenCalled();
            expect(fetcher).not.toHaveBeenCalled();
        },
    );
    it.each([
        "https://outside.invalid",
        "//outside.invalid",
        "/\\outside.invalid",
        "file:///tmp/tokens",
        "relative/proxy",
        "/proxy?next=https://outside.invalid",
    ])("rejects credential-bearing endpoint %s", (baseUrl) => {
        expect(() => new Panel3SessionClient({ baseUrl, getMatrixAccessToken: () => "matrix-token" })).toThrow(
            "workspace endpoint is not trusted",
        );
    });
    it.each(["null", "file:///tmp/workspace", "blob:https://example.invalid/workspace"])(
        "rejects opaque browser origin %s without dispatching",
        (origin) => {
            const originalLocation = location;
            const fetcher = vi.fn();
            const getMatrixAccessToken = vi.fn(() => "matrix-token");
            vi.stubGlobal("location", { origin });
            try {
                expect(() => new Panel3SessionClient({ baseUrl: "/proxy", fetcher, getMatrixAccessToken })).toThrow(
                    "workspace endpoint is not trusted",
                );
                expect(fetcher).not.toHaveBeenCalled();
                expect(getMatrixAccessToken).not.toHaveBeenCalled();
            } finally {
                vi.stubGlobal("location", originalLocation);
            }
        },
    );
    it.each([
        ["origin-only", location.origin, `${location.origin}/api/session/v1/exchange`],
        ["subpath", `${location.origin}/app/`, `${location.origin}/app/api/session/v1/exchange`],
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
        const fetcher = vi
            .fn()
            .mockResolvedValueOnce(response(exchange))
            .mockResolvedValueOnce(response(invalidContext));
        const client = new Panel3SessionClient({ baseUrl: "/", fetcher, getMatrixAccessToken: () => "matrix-token" });
        await client.login({ homeserver: "https://matrix.test" });
        await expect(client.loadContext("!room:test")).rejects.toThrow(
            "The workspace returned an invalid room context.",
        );
    });
    it("refreshes by exchange and sends CSRF on logout", async () => {
        const refreshed = { ...exchange, requestId: "req-3", sessionId: "session-2", csrfToken: "csrf-3" };
        const fetcher = vi
            .fn()
            .mockResolvedValueOnce(response(exchange))
            .mockResolvedValueOnce(response(refreshed))
            .mockResolvedValueOnce(response(null, 204));
        const client = new Panel3SessionClient({ baseUrl: "/", fetcher, getMatrixAccessToken: () => "matrix-token" });
        await client.login({ homeserver: "https://matrix.test" });
        await client.refresh({ homeserver: "https://matrix.test" });
        await client.logout(false);
        expect(fetcher.mock.calls[2][1].headers.get("X-CSRF-Token")).toBe("csrf-3");
        expect(JSON.parse(fetcher.mock.calls[2][1].body)).toMatchObject({
            kind: "session.logout.request",
            sessionId: "session-2",
            revokeAll: false,
        });
    });
    it.each([
        [401, "UNAUTHENTICATED", "expired"],
        [403, "FORBIDDEN", "unavailable"],
        [503, "SERVICE_UNAVAILABLE", "unavailable"],
        [400, "BAD_REQUEST", "error"],
    ] as const)("maps %s contract failures to %s / %s", async (httpStatus, code, state) => {
        const fetcher = vi
            .fn()
            .mockResolvedValue(
                response({ error: { code, httpStatus, message: "Failed", retryable: httpStatus >= 500 } }, httpStatus),
            );
        const client = new Panel3SessionClient({ baseUrl: "/", fetcher, getMatrixAccessToken: () => "matrix-token" });
        const error = await client.login({ homeserver: "https://matrix.test" }).catch((reason) => reason);
        expect(error).toBeInstanceOf(Panel3SessionError);
        expect(error).toMatchObject({ status: httpStatus, code, state });
    });
});
