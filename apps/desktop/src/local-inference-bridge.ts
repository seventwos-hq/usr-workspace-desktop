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

export interface LocalInferenceBridgeConfig {
    baseUrl: string;
    healthTimeoutMs: number;
    requestTimeoutMs: number;
    maxMemoryBytes: number;
    fallback: "cloud";
}

export type LocalInferenceHealth =
    | { status: "ready"; memoryBytes: number }
    | { status: "unavailable"; memoryBytes?: number; reason: "unhealthy" | "memory-cap" | "timeout" };

export type LocalInferenceRoute =
    | { route: "local"; reason: "ok" }
    | { route: "cloud"; reason: "local-unhealthy" | "memory-cap" | "timeout" };

interface HealthPayload {
    ok: boolean;
    memoryBytes: number;
}

type FetchResult<T> = { status: "ok"; value: T } | { status: "unhealthy" } | { status: "timeout" };

export class LocalInferenceBridge {
    public constructor(
        private readonly config: LocalInferenceBridgeConfig,
        private readonly fetcher: typeof fetch = fetch,
    ) {
        this.validateConfig();
    }

    public async health(): Promise<LocalInferenceHealth> {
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
        );
        if (result.status === "timeout") return { status: "unavailable", reason: "timeout" };
        if (result.status === "unhealthy") return { status: "unavailable", reason: "unhealthy" };
        if (result.value.memoryBytes > this.config.maxMemoryBytes) {
            return { status: "unavailable", memoryBytes: result.value.memoryBytes, reason: "memory-cap" };
        }
        return { status: "ready", memoryBytes: result.value.memoryBytes };
    }

    public async route(request: LocalInferenceRequest): Promise<LocalInferenceRoute> {
        const health = await this.health();
        if (health.status === "unavailable") return this.fallback(health.reason);

        const result = await this.fetchWithTimeout(
            this.url("/inference"),
            this.config.requestTimeoutMs,
            {
                method: "POST",
                headers: { "Accept": "application/json", "Content-Type": "application/json" },
                body: JSON.stringify(request),
            },
            async (response) => {
                if (!response.ok) throw new InferenceHttpError(response.status);
                await response.arrayBuffer();
            },
        );
        if (result.status === "timeout") return this.fallback("timeout");
        if (result.status === "unhealthy") return this.fallback("local-unhealthy");
        return { route: "local", reason: "ok" };
    }

    private fallback(reason: "unhealthy" | "local-unhealthy" | "memory-cap" | "timeout"): LocalInferenceRoute {
        return {
            route: this.config.fallback,
            reason: reason === "memory-cap" || reason === "timeout" ? reason : "local-unhealthy",
        };
    }

    private url(path: string): string {
        return `${this.config.baseUrl.replace(/\/$/, "")}${path}`;
    }

    private async fetchWithTimeout<T>(
        url: string,
        timeoutMs: number,
        init: RequestInit,
        consume: (response: Response) => Promise<T>,
    ): Promise<FetchResult<T>> {
        const controller = new AbortController();
        const deadline = Date.now() + timeoutMs;
        const raceDeadline = async <U>(operation: Promise<U>): Promise<U> => {
            const remaining = Math.max(deadline - Date.now(), 0);
            let timer: ReturnType<typeof setTimeout> | undefined;
            const timeout = new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => {
                    controller.abort();
                    reject(new DOMException("Local inference request timed out", "AbortError"));
                }, remaining);
            });
            try {
                return await Promise.race([operation, timeout]);
            } finally {
                if (timer !== undefined) clearTimeout(timer);
            }
        };

        try {
            const response = await raceDeadline(this.fetcher(url, { ...init, signal: controller.signal }));
            const value = await raceDeadline(consume(response));
            return { status: "ok", value };
        } catch {
            return { status: controller.signal.aborted ? "timeout" : "unhealthy" };
        }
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

class InferenceHttpError extends Error {
    public constructor(status: number) {
        super(`Local inference request failed with HTTP status ${status}`);
        this.name = "InferenceHttpError";
    }
}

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
