/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { z } from "zod";

export type Panel3FailureState = "expired" | "unavailable" | "error";
export interface Panel3ContractError {
    code: string;
    httpStatus: number;
    message: string;
    retryable: boolean;
    retryAfterSeconds?: number;
}
export interface SessionExchangeResult {
    contractVersion: "v1";
    kind: "session.exchange.result";
    requestId: string;
    sessionId: string;
    csrfToken: string;
    expiresAt: string;
    cookie: { name: string; secure: boolean; httpOnly: boolean; sameSite: string; path: string; maxAgeSeconds: number };
}
export interface WorkspaceContext {
    contractVersion: "v1";
    kind: "workspace.context";
    requestId: string;
    sessionId: string;
    roomId: string;
    tier: "small" | "medium" | "large" | "enterprise";
    user: { id: string; displayName: string };
    roles: string[];
    capabilities: string[];
    privacyLabel: string;
    session: { expiresAt: string; revoked: boolean };
    revision: number;
    csrf: { header: "X-CSRF-Token"; tokenSource: string; token: string };
}
export class Panel3SessionError extends Error {
    public constructor(
        message: string,
        public readonly status?: number,
        public readonly code = "REQUEST_FAILED",
        public readonly state: Panel3FailureState = "error",
        public readonly retryable = false,
    ) {
        super(message);
        this.name = "Panel3SessionError";
    }
}
export interface Panel3SessionClientOptions {
    baseUrl?: string;
    fetcher?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    getMatrixAccessToken: () => string | undefined | Promise<string | undefined>;
    clientVersion?: string;
}

const nonEmpty = z.string().min(1);
const exchangeSchema = z.object({
    contractVersion: z.literal("v1"),
    kind: z.literal("session.exchange.result"),
    requestId: nonEmpty,
    sessionId: nonEmpty,
    csrfToken: nonEmpty,
    expiresAt: nonEmpty,
    cookie: z.object({
        name: nonEmpty,
        secure: z.boolean(),
        httpOnly: z.boolean(),
        sameSite: nonEmpty,
        path: nonEmpty,
        maxAgeSeconds: z.number().int().nonnegative(),
    }),
});
const contextSchema = z.object({
    contractVersion: z.literal("v1"),
    kind: z.literal("workspace.context"),
    requestId: nonEmpty,
    sessionId: nonEmpty,
    roomId: nonEmpty,
    tier: z.enum(["small", "medium", "large", "enterprise"]),
    user: z.object({ id: nonEmpty, displayName: z.string() }),
    roles: z.array(z.string()),
    capabilities: z.array(z.string()),
    privacyLabel: nonEmpty,
    session: z.object({ expiresAt: nonEmpty, revoked: z.boolean() }),
    revision: z.number().int().nonnegative(),
    csrf: z.object({ header: z.literal("X-CSRF-Token"), tokenSource: nonEmpty, token: nonEmpty }),
});
const errorSchema = z.object({
    code: nonEmpty,
    httpStatus: z.number(),
    message: nonEmpty,
    retryable: z.boolean(),
    retryAfterSeconds: z.number().optional(),
});

function currentBrowserOrigin(): string {
    try {
        const origin = typeof window === "undefined" ? undefined : window.location?.origin;
        if (origin && origin !== "null") return origin;
    } catch {
        // Fall through to a contract error rather than exposing a runtime failure.
    }
    throw new Panel3SessionError("The workspace URL configuration is invalid.", 400, "INVALID_URL");
}
function httpUrl(value: string, requiredOrigin?: string): URL {
    let url: URL;
    try {
        url = new URL(value.trim());
    } catch {
        throw new Panel3SessionError("The workspace URL configuration is invalid.", 400, "INVALID_URL");
    }
    if (
        !["https:", "http:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        (requiredOrigin && url.origin !== requiredOrigin)
    ) {
        throw new Panel3SessionError("The workspace URL configuration is invalid.", 400, "INVALID_URL");
    }
    return url;
}
function failure(response: Response, payload: unknown): Panel3SessionError {
    const detail =
        payload && typeof payload === "object" && "error" in payload
            ? errorSchema.safeParse(payload.error).data
            : undefined;
    const status = response.status;
    const state: Panel3FailureState =
        status === 401 ? "expired" : status === 403 || status === 503 ? "unavailable" : "error";
    const message =
        detail?.message ??
        (state === "expired"
            ? "Your workspace session expired."
            : state === "unavailable"
              ? "This workspace is unavailable."
              : "The workspace request failed.");
    return new Panel3SessionError(message, status, detail?.code ?? "REQUEST_FAILED", state, detail?.retryable ?? false);
}
export class Panel3SessionClient {
    private readonly baseUrl?: URL;
    private readonly fetcher: NonNullable<Panel3SessionClientOptions["fetcher"]>;
    private readonly getMatrixAccessToken: Panel3SessionClientOptions["getMatrixAccessToken"];
    private readonly clientVersion: string;
    private exchangeResult?: SessionExchangeResult;
    private csrfToken?: string;
    public constructor({
        baseUrl = "",
        fetcher = (input, init) => fetch(input, init),
        getMatrixAccessToken,
        clientVersion = "1.0.0",
    }: Panel3SessionClientOptions) {
        this.baseUrl = baseUrl ? httpUrl(baseUrl, currentBrowserOrigin()) : undefined;
        this.fetcher = fetcher;
        this.getMatrixAccessToken = getMatrixAccessToken;
        this.clientVersion = clientVersion;
    }
    public async login(options: { homeserver: string }): Promise<SessionExchangeResult> {
        return this.exchange(options);
    }
    public async refresh(options: { homeserver: string }): Promise<SessionExchangeResult> {
        return this.exchange(options);
    }
    private async exchange({ homeserver }: { homeserver: string }): Promise<SessionExchangeResult> {
        const normalizedHomeserver = httpUrl(homeserver).href.replace(/\/$/, "");
        const matrixAccessToken = await this.getMatrixAccessToken();
        if (!matrixAccessToken?.trim())
            throw new Panel3SessionError("Sign in again to open this workspace.", 401, "UNAUTHENTICATED", "expired");
        const body = {
            contractVersion: "v1",
            kind: "session.exchange.request",
            requestId: crypto.randomUUID(),
            matrixAccessToken,
            homeserver: normalizedHomeserver,
            client: { name: "seventwos-canvas", version: this.clientVersion },
        };
        const payload = await this.request("/api/session/v1/exchange", { method: "POST", body: JSON.stringify(body) });
        if (!exchangeSchema.safeParse(payload).success)
            throw new Panel3SessionError("The workspace returned an invalid session.");
        const result = payload as SessionExchangeResult;
        this.exchangeResult = result;
        this.csrfToken = result.csrfToken;
        return result;
    }
    /** Current CSRF token, rotated on login/loadContext; throws if no session. */
    public csrfTokenValue(): string {
        if (!this.csrfToken)
            throw new Panel3SessionError("Sign in again to open this workspace.", 401, "UNAUTHENTICATED", "expired");
        return this.csrfToken;
    }
    public async loadContext(roomId: string): Promise<WorkspaceContext> {
        if (!this.exchangeResult)
            throw new Panel3SessionError("Sign in again to open this workspace.", 401, "UNAUTHENTICATED", "expired");
        const payload = await this.request(
            "/api/workspace/v1/context",
            { method: "POST", body: JSON.stringify({ roomId }) },
            this.csrfToken,
        );
        if (!contextSchema.safeParse(payload).success)
            throw new Panel3SessionError("The workspace returned an invalid room context.");
        const result = payload as WorkspaceContext;
        if (result.roomId !== roomId || result.sessionId !== this.exchangeResult.sessionId)
            throw new Panel3SessionError("The workspace returned an invalid room context.");
        if (result.session.revoked)
            throw new Panel3SessionError("Your workspace session expired.", 401, "SESSION_REVOKED", "expired");
        this.csrfToken = result.csrf.token;
        return result;
    }
    public async logout(revokeAll = false): Promise<void> {
        if (!this.exchangeResult) return;
        try {
            await this.request(
                "/api/session/v1/logout",
                {
                    method: "POST",
                    body: JSON.stringify({
                        contractVersion: "v1",
                        kind: "session.logout.request",
                        requestId: crypto.randomUUID(),
                        sessionId: this.exchangeResult.sessionId,
                        revokeAll,
                    }),
                },
                this.csrfToken,
                true,
            );
        } finally {
            this.exchangeResult = undefined;
            this.csrfToken = undefined;
        }
    }
    private async request(path: string, init: RequestInit, csrfToken?: string, allowEmpty = false): Promise<unknown> {
        const headers = new Headers(init.headers);
        headers.set("Accept", "application/json");
        headers.set("Content-Type", "application/json");
        if (csrfToken) headers.set("X-CSRF-Token", csrfToken);
        const baseUrl = this.baseUrl;
        const requestUrl = baseUrl
            ? new URL(`${baseUrl.pathname.replace(/\/$/, "")}${path}`, baseUrl.origin).href
            : path;
        let response: Response;
        try {
            response = await this.fetcher(requestUrl, { ...init, headers, credentials: "include" });
        } catch {
            throw new Panel3SessionError("The workspace could not connect. Check your connection and retry.");
        }
        let payload: unknown;
        try {
            payload = await response.text().then((text) => (text ? JSON.parse(text) : undefined));
        } catch {
            if (response.ok) throw new Panel3SessionError("The workspace returned an unreadable response.");
        }
        if (!response.ok) throw failure(response, payload);
        return allowEmpty ? undefined : payload;
    }
}
