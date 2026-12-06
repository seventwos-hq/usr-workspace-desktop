/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";

import { LocalInferenceBridge, type LocalInferenceRequest } from "./local-inference-bridge.js";

const request: LocalInferenceRequest = {
    id: "request-1",
    model: "local-chat",
    messages: [{ role: "user", content: "Hello" }],
};

const config = {
    baseUrl: "http://127.0.0.1:11434",
    healthTimeoutMs: 50,
    requestTimeoutMs: 100,
    maxMemoryBytes: 4_000_000_000,
    fallback: "cloud" as const,
};

function bridge(fetcher: typeof fetch, overrides: Partial<typeof config> = {}) {
    return new LocalInferenceBridge({ ...config, ...overrides }, fetcher);
}

describe("LocalInferenceBridge", () => {
    it("accepts a healthy local runtime at the exact memory cap", async () => {
        const fetcher = vi
            .fn<typeof fetch>()
            .mockResolvedValue(Response.json({ ok: true, memoryBytes: config.maxMemoryBytes }));

        await expect(bridge(fetcher).health()).resolves.toEqual({
            status: "ready",
            memoryBytes: config.maxMemoryBytes,
        });
        expect(fetcher).toHaveBeenCalledWith(
            "http://127.0.0.1:11434/health",
            expect.objectContaining({ method: "GET", signal: expect.any(AbortSignal) }),
        );
    });

    it("routes a successful inference request to local and consumes its response", async () => {
        const fetcher = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(Response.json({ ok: true, memoryBytes: 1 }))
            .mockResolvedValueOnce(Response.json({ result: "done" }));

        await expect(bridge(fetcher).route(request)).resolves.toEqual({ route: "local", reason: "ok" });
        expect(fetcher).toHaveBeenLastCalledWith(
            "http://127.0.0.1:11434/inference",
            expect.objectContaining({ method: "POST", body: JSON.stringify(request) }),
        );
    });

    it.each([
        ["unhealthy", Response.json({ ok: false }), "local-unhealthy"],
        ["non-2xx", new Response("unhealthy", { status: 503 }), "local-unhealthy"],
        ["malformed JSON", new Response("{"), "local-unhealthy"],
        ["null JSON", new Response("null"), "local-unhealthy"],
        ["primitive JSON", Response.json(true), "local-unhealthy"],
    ])("falls back for a %s health response", async (_name, response, reason) => {
        const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response);

        await expect(bridge(fetcher).route(request)).resolves.toEqual({ route: "cloud", reason });
    });

    it("treats negative runtime memory reports as unhealthy", async () => {
        const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true, memoryBytes: -1 }));

        await expect(bridge(fetcher).health()).resolves.toEqual({
            status: "unavailable",
            reason: "unhealthy",
        });
    });

    it("falls back when the local runtime exceeds the memory cap", async () => {
        const fetcher = vi
            .fn<typeof fetch>()
            .mockResolvedValue(Response.json({ ok: true, memoryBytes: config.maxMemoryBytes + 1 }));

        await expect(bridge(fetcher).route(request)).resolves.toEqual({
            route: "cloud",
            reason: "memory-cap",
        });
    });

    it("falls back when health request stalls", async () => {
        vi.useFakeTimers();
        try {
            const fetcher = vi.fn<typeof fetch>().mockImplementation(
                (_url, init) =>
                    new Promise((_resolve, reject) => {
                        init?.signal?.addEventListener("abort", () =>
                            reject(new DOMException("aborted", "AbortError")),
                        );
                    }),
            );

            const result = bridge(fetcher).route(request);
            await vi.advanceTimersByTimeAsync(config.healthTimeoutMs);
            await expect(result).resolves.toEqual({ route: "cloud", reason: "timeout" });
        } finally {
            vi.useRealTimers();
        }
    });

    it("falls back when the health body stalls", async () => {
        vi.useFakeTimers();
        try {
            const response = new Response(new ReadableStream({ start: () => undefined }), { status: 200 });
            const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response);

            const result = bridge(fetcher).health();
            await vi.advanceTimersByTimeAsync(config.healthTimeoutMs);
            await expect(result).resolves.toEqual({ status: "unavailable", reason: "timeout" });
        } finally {
            vi.useRealTimers();
        }
    });

    it("falls back after an inference request timeout", async () => {
        vi.useFakeTimers();
        try {
            const fetcher = vi
                .fn<typeof fetch>()
                .mockResolvedValueOnce(Response.json({ ok: true, memoryBytes: 1 }))
                .mockImplementationOnce(
                    (_url, init) =>
                        new Promise((_resolve, reject) => {
                            init?.signal?.addEventListener("abort", () =>
                                reject(new DOMException("aborted", "AbortError")),
                            );
                        }),
                );

            const result = bridge(fetcher).route(request);
            await vi.advanceTimersByTimeAsync(config.requestTimeoutMs);
            await expect(result).resolves.toEqual({ route: "cloud", reason: "timeout" });
        } finally {
            vi.useRealTimers();
        }
    });

    it("enforces the inference timeout across headers and body consumption", async () => {
        vi.useFakeTimers();
        try {
            const stalledBody = new Response(new ReadableStream({ start: () => undefined }), { status: 200 });
            const fetcher = vi
                .fn<typeof fetch>()
                .mockResolvedValueOnce(Response.json({ ok: true, memoryBytes: 1 }))
                .mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(stalledBody), 40)));

            const result = bridge(fetcher).route(request);
            await vi.advanceTimersByTimeAsync(config.requestTimeoutMs + 1);
            await expect(result).resolves.toEqual({ route: "cloud", reason: "timeout" });
        } finally {
            vi.useRealTimers();
        }
    });

    it("falls back for a non-2xx inference response", async () => {
        const fetcher = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(Response.json({ ok: true, memoryBytes: 1 }))
            .mockResolvedValueOnce(new Response("failed", { status: 500 }));

        await expect(bridge(fetcher).route(request)).resolves.toEqual({
            route: "cloud",
            reason: "local-unhealthy",
        });
    });

    it.each(["health", "inference"])("falls back when %s hits a network error", async (stage) => {
        const networkError = new TypeError("fetch failed: ECONNREFUSED");
        const fetcher =
            stage === "health"
                ? vi.fn<typeof fetch>().mockRejectedValue(networkError)
                : vi
                      .fn<typeof fetch>()
                      .mockResolvedValueOnce(Response.json({ ok: true, memoryBytes: 1 }))
                      .mockRejectedValueOnce(networkError);

        await expect(bridge(fetcher).route(request)).resolves.toEqual({
            route: "cloud",
            reason: "local-unhealthy",
        });
    });

    it.each([
        ["NaN memory", { maxMemoryBytes: Number.NaN }],
        ["zero memory", { maxMemoryBytes: 0 }],
        ["negative health timeout", { healthTimeoutMs: -1 }],
        ["NaN health timeout", { healthTimeoutMs: Number.NaN }],
        ["zero request timeout", { requestTimeoutMs: 0 }],
        ["NaN request timeout", { requestTimeoutMs: Number.NaN }],
        ["non-loopback hostname", { baseUrl: "http://localhost.evil.test:11434" }],
        ["remote IP", { baseUrl: "http://192.168.1.5:11434" }],
        ["invalid loopback octet", { baseUrl: "http://127.0.0.999:11434" }],
        ["port zero", { baseUrl: "http://127.0.0.1:0" }],
    ])("rejects %s config", (_name, overrides) => {
        expect(() => bridge(vi.fn<typeof fetch>(), overrides)).toThrow();
    });
});
