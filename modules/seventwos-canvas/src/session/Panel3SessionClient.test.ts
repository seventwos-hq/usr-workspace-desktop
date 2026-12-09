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
const token = () => "matrix-token";

describe("Panel3SessionClient", () => {
    it("exchanges a Matrix token with credentials and loads room context using CSRF", async () => {
        const fetcher = vi.fn().mockResolvedValueOnce(response(exchange)).mockResolvedValueOnce(response(context));
        const client = new Panel3SessionClient({ fetcher, clientVersion: "1.2.3", getMatrixAccessToken: token });
        await client.login({ homeserver: "https://matrix.test/" });
        await expect(client.loadContext("!room:test")).resolves.toEqual(context);
        expect(fetcher).toHaveBeenNthCalledWith(
            1,
            "/api/session/v1/exchange",
            expect.objectContaining({ method: "POST", credentials: "include" }),
        );
        expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({
            kind: "session.exchange.request",
            matrixAccessToken: "matrix-token",
            homeserver: "https://matrix.test",
            client: { name: "seventwos-canvas", version: "1.2.3" },
        });
        expect(fetcher.mock.calls[1][1].headers.get("X-CSRF-Token")).toBe("csrf-1");
    });
    it("resolves request paths against a normalized configured base URL", async () => {
        const fetcher = vi.fn().mockResolvedValue(response(exchange));
        const client = new Panel3SessionClient({
            baseUrl: ` ${location.origin}/root/ `,
            fetcher,
            getMatrixAccessToken: token,
        });
        await client.login({ homeserver: "http://matrix.test:80/" });
        expect(fetcher.mock.calls[0][0]).toBe(`${location.origin}/root/api/session/v1/exchange`);
        expect(JSON.parse(fetcher.mock.calls[0][1].body).homeserver).toBe("http://matrix.test");
    });
    it.each([
        "javascript:alert(1)",
        "file:///tmp/token",
        "ftp://matrix.test",
        "ws://matrix.test",
        "//evil.test",
        "https://user:pass@matrix.test",
        "https://matrix.test/?next=https://evil.test",
        "https://matrix.test/#evil",
    ])("rejects hostile homeserver %s without reading or disclosing the token", async (homeserver) => {
        const fetcher = vi.fn();
        const getMatrixAccessToken = vi.fn(token);
        const client = new Panel3SessionClient({ fetcher, getMatrixAccessToken });
        await expect(client.login({ homeserver })).rejects.toMatchObject({ code: "INVALID_URL", status: 400 });
        expect(getMatrixAccessToken).not.toHaveBeenCalled();
        expect(fetcher).not.toHaveBeenCalled();
    });
    it.each([
        "javascript:alert(1)",
        "https://evil.test/root/",
        "https://user:pass@workspace.test",
        "https://workspace.test/api?next=evil",
        "https://workspace.test/#evil",
    ])("rejects unsafe configured base URL %s", (baseUrl) => {
        const fetcher = vi.fn();
        const getMatrixAccessToken = vi.fn(token);
        expect(() => new Panel3SessionClient({ baseUrl, fetcher, getMatrixAccessToken })).toThrow(
            "The workspace URL configuration is invalid.",
        );
        expect(getMatrixAccessToken).not.toHaveBeenCalled();
        expect(fetcher).not.toHaveBeenCalled();
    });
    it("fails closed with a contract error when a configured base URL has no browser origin", () => {
        vi.stubGlobal("window", undefined);
        try {
            expect(
                () => new Panel3SessionClient({ baseUrl: "https://workspace.test", getMatrixAccessToken: token }),
            ).toThrowError(Panel3SessionError);
            expect(
                () => new Panel3SessionClient({ baseUrl: "https://workspace.test", getMatrixAccessToken: token }),
            ).toThrowError(expect.objectContaining({ code: "INVALID_URL" }));
        } finally {
            vi.unstubAllGlobals();
        }
    });
    it.each([
        ["wrong contract", { ...exchange, contractVersion: "v2" }],
        ["missing cookie", { ...exchange, cookie: undefined }],
        ["invalid cookie", { ...exchange, cookie: { ...exchange.cookie, maxAgeSeconds: "60" } }],
        ["empty CSRF token", { ...exchange, csrfToken: "" }],
    ])("rejects exchange with %s", async (_label, invalidExchange) => {
        const client = new Panel3SessionClient({
            fetcher: vi.fn().mockResolvedValue(response(invalidExchange)),
            getMatrixAccessToken: token,
        });
        await expect(client.login({ homeserver: "https://matrix.test" })).rejects.toThrow(
            "The workspace returned an invalid session.",
        );
    });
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
        ["wrong session", { ...context, sessionId: "other-session" }],
        ["wrong contract", { ...context, contractVersion: "v2" }],
        ["invalid user", { ...context, user: { id: 42, displayName: "User" } }],
        ["invalid roles", { ...context, roles: [42] }],
        ["missing CSRF token", { ...context, csrf: undefined }],
        ["non-string CSRF token", { ...context, csrf: { ...context.csrf, token: 42 } }],
        ["empty CSRF token", { ...context, csrf: { ...context.csrf, token: "" } }],
    ])("rejects context with %s", async (_label, invalidContext) => {
        const fetcher = vi
            .fn()
            .mockResolvedValueOnce(response(exchange))
            .mockResolvedValueOnce(response(invalidContext));
        const client = new Panel3SessionClient({ fetcher, getMatrixAccessToken: token });
        await client.login({ homeserver: "https://matrix.test" });
        await expect(client.loadContext("!room:test")).rejects.toThrow(
            "The workspace returned an invalid room context.",
        );
    });
    it.each([
        ["malformed", "{", "The workspace returned an unreadable response."],
        ["empty", "", "The workspace returned an invalid session."],
        ["null", "null", "The workspace returned an invalid session."],
    ])("rejects %s exchange JSON", async (_label, body, message) => {
        const fetcher = vi.fn().mockResolvedValue(new Response(body, { status: 200 }));
        const client = new Panel3SessionClient({ fetcher, getMatrixAccessToken: token });
        await expect(client.login({ homeserver: "https://matrix.test" })).rejects.toThrow(message);
    });
    it("rejects empty context JSON", async () => {
        const fetcher = vi
            .fn()
            .mockResolvedValueOnce(response(exchange))
            .mockResolvedValueOnce(new Response("", { status: 200 }));
        const client = new Panel3SessionClient({ fetcher, getMatrixAccessToken: token });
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
        const client = new Panel3SessionClient({ fetcher, getMatrixAccessToken: token });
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
    it("clears the local session when logout has a network failure", async () => {
        const fetcher = vi.fn().mockResolvedValueOnce(response(exchange)).mockRejectedValueOnce(new Error("offline"));
        const client = new Panel3SessionClient({ fetcher, getMatrixAccessToken: token });
        await client.login({ homeserver: "https://matrix.test" });
        await expect(client.logout()).rejects.toThrow(
            "The workspace could not connect. Check your connection and retry.",
        );
        await expect(client.loadContext("!room:test")).rejects.toMatchObject({ code: "UNAUTHENTICATED", status: 401 });
        expect(fetcher).toHaveBeenCalledTimes(2);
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
        const client = new Panel3SessionClient({ fetcher, getMatrixAccessToken: token });
        const error = await client.login({ homeserver: "https://matrix.test" }).catch((reason) => reason);
        expect(error).toBeInstanceOf(Panel3SessionError);
        expect(error).toMatchObject({ status: httpStatus, code, state });
    });
    it("preserves the transport status when a contract error spoofs httpStatus", async () => {
        const fetcher = vi
            .fn()
            .mockResolvedValue(
                response(
                    { error: { code: "UNAUTHENTICATED", httpStatus: 200, message: "Failed", retryable: false } },
                    401,
                ),
            );
        const client = new Panel3SessionClient({ fetcher, getMatrixAccessToken: token });
        await expect(client.login({ homeserver: "https://matrix.test" })).rejects.toMatchObject({
            status: 401,
            code: "UNAUTHENTICATED",
            state: "expired",
        });
    });
});
