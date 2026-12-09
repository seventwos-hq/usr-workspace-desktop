/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

export type Panel3FailureState = "expired" | "unavailable" | "error";
export interface Panel3ContractError { code: string; httpStatus: number; message: string; retryable: boolean; retryAfterSeconds?: number }
export interface SessionExchangeResult {
    contractVersion: "v1"; kind: "session.exchange.result"; requestId: string; sessionId: string; csrfToken: string;
    expiresAt: string; cookie: { name: string; secure: boolean; httpOnly: boolean; sameSite: string; path: string; maxAgeSeconds: number };
}
export interface WorkspaceContext {
    contractVersion: "v1"; kind: "workspace.context"; requestId: string; sessionId: string; roomId: string;
    tier: "small" | "medium" | "large" | "enterprise";
    user: { id: string; displayName: string }; roles: string[]; capabilities: string[]; privacyLabel: string;
    session: { expiresAt: string; revoked: boolean }; revision: number;
    csrf: { header: "X-CSRF-Token"; tokenSource: string; token: string };
}
export class Panel3SessionError extends Error {
    public constructor(message: string, public readonly status?: number, public readonly code = "REQUEST_FAILED", public readonly state: Panel3FailureState = "error", public readonly retryable = false) {
        super(message); this.name = "Panel3SessionError";
    }
}
export interface Panel3SessionClientOptions {
    baseUrl?: string; fetcher?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    getMatrixAccessToken: () => string | undefined | Promise<string | undefined>; clientVersion?: string;
}
function failure(response: Response, payload: unknown): Panel3SessionError {
    const detail = payload && typeof payload === "object" && "error" in payload ? (payload as { error: Partial<Panel3ContractError> }).error : {};
    const status = detail.httpStatus ?? response.status;
    const state: Panel3FailureState = status === 401 ? "expired" : status === 403 || status === 503 ? "unavailable" : "error";
    const message = detail.message ?? (state === "expired" ? "Your workspace session expired." : state === "unavailable" ? "This workspace is unavailable." : "The workspace request failed.");
    return new Panel3SessionError(message, status, detail.code, state, detail.retryable ?? false);
}
export class Panel3SessionClient {
    private readonly baseUrl: string; private readonly fetcher: NonNullable<Panel3SessionClientOptions["fetcher"]>;
    private readonly getMatrixAccessToken: Panel3SessionClientOptions["getMatrixAccessToken"]; private readonly clientVersion: string;
    private exchangeResult?: SessionExchangeResult; private csrfToken?: string;
    public constructor({ baseUrl = "", fetcher = (input, init) => fetch(input, init), getMatrixAccessToken, clientVersion = "1.0.0" }: Panel3SessionClientOptions) {
        this.baseUrl = baseUrl.replace(/\/$/, ""); this.fetcher = fetcher; this.getMatrixAccessToken = getMatrixAccessToken; this.clientVersion = clientVersion;
    }
    public async login(options: { homeserver: string }): Promise<SessionExchangeResult> { return this.exchange(options); }
    public async refresh(options: { homeserver: string }): Promise<SessionExchangeResult> { return this.exchange(options); }
    private async exchange({ homeserver }: { homeserver: string }): Promise<SessionExchangeResult> {
        const matrixAccessToken = await this.getMatrixAccessToken();
        if (!matrixAccessToken?.trim()) throw new Panel3SessionError("Sign in again to open this workspace.", 401, "UNAUTHENTICATED", "expired");
        const body = { contractVersion: "v1", kind: "session.exchange.request", requestId: crypto.randomUUID(), matrixAccessToken, homeserver, client: { name: "seventwos-canvas", version: this.clientVersion } };
        const payload = await this.request("/api/session/v1/exchange", { method: "POST", body: JSON.stringify(body) });
        const result = payload as SessionExchangeResult;
        if (result?.kind !== "session.exchange.result" || !result.sessionId || !result.csrfToken) throw new Panel3SessionError("The workspace returned an invalid session.");
        this.exchangeResult = result; this.csrfToken = result.csrfToken; return result;
    }
    public async loadContext(roomId: string): Promise<WorkspaceContext> {
        if (!this.exchangeResult) throw new Panel3SessionError("Sign in again to open this workspace.", 401, "UNAUTHENTICATED", "expired");
        const payload = await this.request("/api/workspace/v1/context", { method: "POST", body: JSON.stringify({ roomId }) }, this.csrfToken);
        const result = payload as WorkspaceContext;
        if (result?.kind !== "workspace.context" || result.roomId !== roomId) throw new Panel3SessionError("The workspace returned an invalid room context.");
        if (!result.session || typeof result.session !== "object") throw new Panel3SessionError("The workspace returned an invalid room context.");
        if (result.session.revoked) throw new Panel3SessionError("Your workspace session expired.", 401, "SESSION_REVOKED", "expired");
        if (!Array.isArray(result.capabilities) || !result.capabilities.every((capability) => typeof capability === "string") || typeof result.privacyLabel !== "string" || !result.privacyLabel.trim()) throw new Panel3SessionError("The workspace returned an invalid room context.");
        if (typeof result.csrf?.token !== "string" || !result.csrf.token) throw new Panel3SessionError("The workspace returned an invalid room context.");
        this.csrfToken = result.csrf.token; return result;
    }
    public async logout(revokeAll = false): Promise<void> {
        if (!this.exchangeResult) return;
        await this.request("/api/session/v1/logout", { method: "POST", body: JSON.stringify({ contractVersion: "v1", kind: "session.logout.request", requestId: crypto.randomUUID(), sessionId: this.exchangeResult.sessionId, revokeAll }) }, this.csrfToken, true);
        this.exchangeResult = undefined; this.csrfToken = undefined;
    }
    private async request(path: string, init: RequestInit, csrfToken?: string, allowEmpty = false): Promise<unknown> {
        const headers = new Headers(init.headers); headers.set("Accept", "application/json"); headers.set("Content-Type", "application/json");
        if (csrfToken) headers.set("X-CSRF-Token", csrfToken);
        let response: Response;
        try { response = await this.fetcher(`${this.baseUrl}${path}`, { ...init, headers, credentials: "include" }); }
        catch { throw new Panel3SessionError("The workspace could not connect. Check your connection and retry."); }
        let payload: unknown;
        try { payload = await response.text().then((text) => text ? JSON.parse(text) : undefined); }
        catch { if (response.ok) throw new Panel3SessionError("The workspace returned an unreadable response."); }
        if (!response.ok) throw failure(response, payload);
        return allowEmpty ? undefined : payload;
    }
}
