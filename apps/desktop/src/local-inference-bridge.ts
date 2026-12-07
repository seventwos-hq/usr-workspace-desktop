/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

export interface LocalInferenceMessage {
    role: "system" | "user" | "assistant";
    content: string;
}

export interface LocalInferenceRequest {
    id: string;
    model: string;
    messages: LocalInferenceMessage[];
}

export interface LocalInferenceResponse {
    id: string;
    model: string;
    content: string;
}

export interface LocalInferenceBridgeConfig {
    baseUrl: string;
    healthTimeoutMs: number;
    requestTimeoutMs: number;
    maxMemoryBytes: number;
    fallback: "cloud" | "remote";
}

export type LocalInferenceHealth =
    | { status: "ready"; memoryBytes: number }
    | { status: "unavailable"; memoryBytes?: number; reason: "unhealthy" | "memory-cap" | "timeout" };

export type LocalInferenceFailureReason = "local-unhealthy" | "invalid-local-response" | "memory-cap" | "timeout";

export type LocalInferenceResult =
    | { route: "local"; response: LocalInferenceResponse }
    | { route: "cloud" | "remote"; response: LocalInferenceResponse; fallbackReason: LocalInferenceFailureReason };

export type LocalInferenceFallback = (
    request: LocalInferenceRequest,
    signal?: AbortSignal,
) => Promise<LocalInferenceResponse>;

export class LocalInferenceError extends Error {
    public constructor(
        public readonly code:
            | "invalid-request"
            | "invalid-response"
            | "local-rejected"
            | "local-unavailable"
            | "cancelled",
        message: string,
        options?: ErrorOptions,
    ) {
        super(message, options);
        this.name = "LocalInferenceError";
    }
}

class LocalInferenceHttpRejectionError extends LocalInferenceError {
    public constructor(status: number) {
        super("local-rejected", `Local inference rejected the request with HTTP ${status}`);
        this.name = "LocalInferenceHttpRejectionError";
    }
}

interface HealthPayload {
    ok: boolean;
    memoryBytes: number;
}

type FetchResult<T> =
    | { status: "ok"; value: T }
    | { status: "unhealthy"; reason: LocalInferenceFailureReason }
    | { status: "timeout" };

export class LocalInferenceBridge {
    public constructor(
        private readonly config: LocalInferenceBridgeConfig,
        private readonly fetcher: typeof fetch = fetch,
        private readonly fallbackClient?: LocalInferenceFallback,
    ) {
        this.validateConfig();
    }

    public async health(signal?: AbortSignal): Promise<LocalInferenceHealth> {
        this.throwIfCancelled(signal);
        const result = await this.fetchWithTimeout(
            this.url("/health"),
            this.config.healthTimeoutMs,
            { method: "GET", headers: { Accept: "application/json" } },
            async (response) => {
                if (!response.ok) throw new Error("unhealthy response");
                const payload: unknown = await response.json();
                if (!isHealthPayload(payload)) throw new Error("invalid health response");
                return payload;
            },
            signal,
        );
        this.throwIfCancelled(signal);
        if (result.status === "timeout") return { status: "unavailable", reason: "timeout" };
        if (result.status === "unhealthy") return { status: "unavailable", reason: "unhealthy" };
        if (result.value.memoryBytes > this.config.maxMemoryBytes) {
            return { status: "unavailable", memoryBytes: result.value.memoryBytes, reason: "memory-cap" };
        }
        return { status: "ready", memoryBytes: result.value.memoryBytes };
    }

    public async infer(request: LocalInferenceRequest, signal?: AbortSignal): Promise<LocalInferenceResult> {
        this.validateRequest(request);
        this.throwIfCancelled(signal);
        const health = await this.health(signal);
        if (health.status === "unavailable")
            return this.fallback(request, normalizeHealthReason(health.reason), signal);

        const result = await this.fetchWithTimeout(
            this.url("/inference"),
            this.config.requestTimeoutMs,
            {
                method: "POST",
                headers: { "Accept": "application/json", "Content-Type": "application/json" },
                body: JSON.stringify(request),
            },
            async (response) => {
                if (!response.ok) {
                    if (response.status >= 400 && response.status < 500) {
                        throw new LocalInferenceHttpRejectionError(response.status);
                    }
                    throw new Error(`HTTP ${response.status}`);
                }
                let payload: unknown;
                try {
                    payload = await response.json();
                } catch (error) {
                    if (error instanceof SyntaxError) {
                        throw new LocalInferenceError("invalid-response", "Local inference returned invalid JSON", {
                            cause: error,
                        });
                    }
                    throw error;
                }
                if (!isInferenceResponse(payload)) {
                    throw new LocalInferenceError("invalid-response", "Local inference returned an invalid response");
                }
                return payload;
            },
            signal,
        );
        this.throwIfCancelled(signal);
        if (result.status === "timeout") return this.fallback(request, "timeout", signal);
        if (result.status === "unhealthy") return this.fallback(request, result.reason, signal);
        return { route: "local", response: result.value };
    }

    /** @deprecated Prefer infer(), which returns the validated inference response. */
    public async route(request: LocalInferenceRequest, signal?: AbortSignal): Promise<LocalInferenceRoute> {
        if (!this.fallbackClient) {
            const result = await this.inferRoute(request, signal);
            return result;
        }
        const result = await this.infer(request, signal);
        if (result.route === "local") return { route: "local", reason: "ok" };
        return { route: result.route, reason: result.fallbackReason };
    }

    private async inferRoute(request: LocalInferenceRequest, signal?: AbortSignal): Promise<LocalInferenceRoute> {
        this.validateRequest(request);
        this.throwIfCancelled(signal);
        const health = await this.health(signal);
        if (health.status === "unavailable") return this.routeFallback(normalizeHealthReason(health.reason));

        const result = await this.fetchWithTimeout(
            this.url("/inference"),
            this.config.requestTimeoutMs,
            {
                method: "POST",
                headers: { "Accept": "application/json", "Content-Type": "application/json" },
                body: JSON.stringify(request),
            },
            async (response) => {
                if (!response.ok) {
                    if (response.status >= 400 && response.status < 500) {
                        throw new LocalInferenceHttpRejectionError(response.status);
                    }
                    throw new Error(`HTTP ${response.status}`);
                }
                await response.arrayBuffer();
            },
            signal,
        );
        this.throwIfCancelled(signal);
        if (result.status === "timeout") return this.routeFallback("timeout");
        if (result.status === "unhealthy") return this.routeFallback(result.reason);
        return { route: "local", reason: "ok" };
    }

    private routeFallback(reason: LocalInferenceFailureReason): LocalInferenceRoute {
        return { route: this.config.fallback, reason };
    }

    private async fallback(
        request: LocalInferenceRequest,
        reason: LocalInferenceFailureReason,
        signal?: AbortSignal,
    ): Promise<LocalInferenceResult> {
        if (!this.fallbackClient) {
            throw new LocalInferenceError("local-unavailable", `Local inference unavailable: ${reason}`);
        }
        this.throwIfCancelled(signal);
        const response: unknown = await this.fallbackClient(request, signal);
        this.throwIfCancelled(signal);
        if (!isInferenceResponse(response)) {
            throw new LocalInferenceError("invalid-response", "Fallback inference returned an invalid response");
        }
        return { route: this.config.fallback, response, fallbackReason: reason };
    }

    private url(path: string): string {
        return `${this.config.baseUrl.replace(/\/$/, "")}${path}`;
    }

    private async fetchWithTimeout<T>(
        url: string,
        timeoutMs: number,
        init: RequestInit,
        consume: (response: Response) => Promise<T>,
        callerSignal?: AbortSignal,
    ): Promise<FetchResult<T>> {
        const controller = new AbortController();
        const abortFromCaller = (): void => controller.abort(callerSignal?.reason);
        callerSignal?.addEventListener("abort", abortFromCaller, { once: true });
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        let response: Response | undefined;
        try {
            response = await raceAbort(this.fetcher(url, { ...init, signal: controller.signal }), controller.signal);
            const value = await raceAbort(consume(response), controller.signal, () => cancelBody(response));
            return { status: "ok", value };
        } catch (error) {
            if (response && controller.signal.aborted) void cancelBody(response);
            if (callerSignal?.aborted) throw cancelledError(error);
            if (error instanceof LocalInferenceHttpRejectionError) throw error;
            return {
                status: controller.signal.aborted ? "timeout" : "unhealthy",
                ...(controller.signal.aborted
                    ? {}
                    : { reason: error instanceof LocalInferenceError ? "invalid-local-response" : "local-unhealthy" }),
            } as FetchResult<T>;
        } finally {
            clearTimeout(timer);
            callerSignal?.removeEventListener("abort", abortFromCaller);
        }
    }

    private validateRequest(request: LocalInferenceRequest): void {
        if (typeof request !== "object" || request === null) {
            throw new LocalInferenceError("invalid-request", "Local inference request does not match the schema");
        }
        const value = request as Partial<LocalInferenceRequest>;
        const validMessages =
            Array.isArray(value.messages) &&
            value.messages.length > 0 &&
            value.messages.every(
                (message) =>
                    message !== null &&
                    typeof message === "object" &&
                    ["system", "user", "assistant"].includes(message.role) &&
                    typeof message.content === "string" &&
                    message.content.length > 0,
            );
        if (
            typeof value.id !== "string" ||
            value.id.length === 0 ||
            typeof value.model !== "string" ||
            value.model.length === 0 ||
            !validMessages
        ) {
            throw new LocalInferenceError("invalid-request", "Local inference request does not match the schema");
        }
    }

    private throwIfCancelled(signal?: AbortSignal): void {
        if (signal?.aborted) throw cancelledError(signal.reason);
    }

    private validateConfig(): void {
        const isPositiveFinite = (value: number): boolean => Number.isFinite(value) && value > 0;
        if (
            !isPositiveFinite(this.config.healthTimeoutMs) ||
            !isPositiveFinite(this.config.requestTimeoutMs) ||
            !isPositiveFinite(this.config.maxMemoryBytes)
        ) {
            throw new Error("Local inference limits must be positive finite numbers");
        }

        let url: URL;
        try {
            url = new URL(this.config.baseUrl);
        } catch {
            throw new Error("Local inference baseUrl must be a valid loopback URL");
        }
        const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
        const loopback =
            hostname === "localhost" ||
            hostname === "::1" ||
            /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(hostname);
        if (
            !loopback ||
            !["http:", "https:"].includes(url.protocol) ||
            url.port === "0" ||
            url.username ||
            url.password
        ) {
            throw new Error("Local inference baseUrl must use loopback without credentials");
        }
    }
}

export type LocalInferenceRoute =
    | { route: "local"; reason: "ok" }
    | { route: "cloud" | "remote"; reason: LocalInferenceFailureReason };

function isHealthPayload(value: unknown): value is HealthPayload {
    if (typeof value !== "object" || value === null) return false;
    const payload = value as Partial<HealthPayload>;
    return (
        payload.ok === true &&
        typeof payload.memoryBytes === "number" &&
        Number.isFinite(payload.memoryBytes) &&
        payload.memoryBytes >= 0
    );
}

function isInferenceResponse(value: unknown): value is LocalInferenceResponse {
    if (typeof value !== "object" || value === null) return false;
    const response = value as Partial<LocalInferenceResponse>;
    return (
        typeof response.id === "string" &&
        response.id.length > 0 &&
        typeof response.model === "string" &&
        response.model.length > 0 &&
        typeof response.content === "string"
    );
}

function normalizeHealthReason(reason: "unhealthy" | "memory-cap" | "timeout"): LocalInferenceFailureReason {
    return reason === "unhealthy" ? "local-unhealthy" : reason;
}

async function cancelBody(response: Response | undefined): Promise<void> {
    try {
        await response?.body?.cancel();
    } catch {
        // A consumer may own a locked reader; aborting the operation remains authoritative.
    }
}

function raceAbort<T>(
    operation: Promise<T>,
    signal: AbortSignal,
    cancel?: () => Promise<void> | undefined,
): Promise<T> {
    if (signal.aborted) {
        void cancel?.();
        return Promise.reject(signal.reason ?? new DOMException("aborted", "AbortError"));
    }
    return new Promise<T>((resolve, reject) => {
        const abort = (): void => {
            void cancel?.();
            reject(signal.reason ?? new DOMException("aborted", "AbortError"));
        };
        signal.addEventListener("abort", abort, { once: true });
        operation.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
}

function cancelledError(cause: unknown): LocalInferenceError {
    return new LocalInferenceError("cancelled", "Local inference request was cancelled", { cause });
}
