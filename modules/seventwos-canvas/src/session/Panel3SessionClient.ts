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
    return new Panel3SessionError(message, status, detail?.code, state, detail?.retryable ?? false);
}
function trustedProxyBase(baseUrl: string): string | undefined {
    if (!baseUrl) return undefined;
    if (typeof location === "undefined") {
        throw new Panel3SessionError("The workspace endpoint requires a browser origin.");
    }
    try {
        const browserOrigin = new URL(location.origin);
        const rootRelative = baseUrl.startsWith("/") && !baseUrl.startsWith("//");
        const absoluteHttp = /^https?:\/\//i.test(baseUrl);
        const target = new URL(baseUrl, browserOrigin);
        if (
            (!rootRelative && !absoluteHttp) ||
            !["http:", "https:"].includes(browserOrigin.protocol) ||
            target.origin !== browserOrigin.origin ||
            target.username ||
            target.password ||
            target.search ||
            target.hash
        ) {
            throw new Panel3SessionError("The workspace endpoint is not trusted.");
        }
        return `${target.origin}${target.pathname.replace(/\/$/, "")}`;
    } catch (error) {
        if (error instanceof Panel3SessionError) throw error;
        throw new Panel3SessionError("The workspace endpoint is not trusted.");
    }
}
export class Panel3SessionClient {
    private readonly baseUrl?: string;
    private credentialTarget?: string;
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
        this.baseUrl = trustedProxyBase(baseUrl);
        this.credentialTarget = this.baseUrl;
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
        if (!this.baseUrl) throw new Panel3SessionError("The workspace endpoint is not trusted.");
        this.credentialTarget = this.baseUrl;
        let homeserverUrl: URL;
        try {
            homeserverUrl = new URL(homeserver);
        } catch {
            throw new Panel3SessionError("The workspace homeserver is not trusted.");
        }
        const localHttp =
            import.meta.env.DEV &&
            homeserverUrl.protocol === "http:" &&
            ["localhost", "127.0.0.1", "::1"].includes(homeserverUrl.hostname);
        if ((homeserverUrl.protocol !== "https:" && !localHttp) || homeserverUrl.username || homeserverUrl.password) {
            throw new Panel3SessionError("The workspace homeserver is not trusted.");
        }
        this.credentialTarget = this.baseUrl;
        const exchangeUrl = `${this.credentialTarget}/api/session/v1/exchange`;
        const matrixAccessToken = await this.getMatrixAccessToken();
        if (!matrixAccessToken?.trim()) {
            throw new Panel3SessionError("Sign in again to open this workspace.", 401, "UNAUTHENTICATED", "expired");
        }
        const body = {
            contractVersion: "v1",
            kind: "session.exchange.request",
            requestId: crypto.randomUUID(),
            homeserver,
            client: { name: "seventwos-canvas", version: this.clientVersion },
        };
        const payload = await this.exchangeRequest(exchangeUrl, {
            method: "POST",
            headers: { Authorization: `Bearer ${matrixAccessToken}` },
            body: JSON.stringify(body),
        });
        if (!exchangeSchema.safeParse(payload).success) {
            throw new Panel3SessionError("The workspace returned an invalid session.");
        }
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
    private async exchangeRequest(exchangeUrl: string, init: RequestInit): Promise<unknown> {
        const headers = new Headers(init.headers);
        headers.set("Accept", "application/json");
        headers.set("Content-Type", "application/json");
        let response: Response;
        try {
            response = await this.fetcher(exchangeUrl, { ...init, headers, credentials: "include" });
        } catch {
            throw new Panel3SessionError("The workspace could not connect. Check your connection and retry.");
        }
        return this.readResponse(response);
    }
    private async request(path: string, init: RequestInit, csrfToken?: string, allowEmpty = false): Promise<unknown> {
        const headers = new Headers(init.headers);
        headers.set("Accept", "application/json");
        headers.set("Content-Type", "application/json");
        if (csrfToken) headers.set("X-CSRF-Token", csrfToken);
        if (!this.credentialTarget) throw new Panel3SessionError("The workspace endpoint is not trusted.");
        let response: Response;
        try {
            response = await this.fetcher(`${this.credentialTarget}${path}`, {
                ...init,
                headers,
                credentials: "include",
            });
        } catch {
            throw new Panel3SessionError("The workspace could not connect. Check your connection and retry.");
        }
        return this.readResponse(response, allowEmpty);
    }
    private async readResponse(response: Response, allowEmpty = false): Promise<unknown> {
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
