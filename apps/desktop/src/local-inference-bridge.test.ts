/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";

import {
    LocalInferenceBridge,
    LocalInferenceError,
    type LocalInferenceFallback,
    type LocalInferenceRequest,
    type LocalInferenceResponse,
} from "./local-inference-bridge.js";

const request: LocalInferenceRequest = {
    id: "request-1",
    model: "local-chat",
    messages: [{ role: "user", content: "Hello" }],
};
const localResponse: LocalInferenceResponse = { id: request.id, model: request.model, content: "Local answer" };
const fallbackResponse: LocalInferenceResponse = { id: request.id, model: request.model, content: "Cloud answer" };
const config = {
    baseUrl: "http://127.0.0.1:11434",
    healthTimeoutMs: 50,
    requestTimeoutMs: 100,
    maxMemoryBytes: 4_000_000_000,
    fallback: "cloud" as const,
};

function bridge(
    fetcher: typeof fetch,
    fallback?: LocalInferenceFallback,
    overrides: Partial<Omit<typeof config, "fallback">> & { fallback?: "cloud" | "remote" } = {},
) {
    return new LocalInferenceBridge({ ...config, ...overrides }, fetcher, fallback);
}

function healthyThen(response: Response): ReturnType<typeof vi.fn<typeof fetch>> {
    return vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ ok: true, memoryBytes: 1 }))
        .mockResolvedValueOnce(response);
}

describe("LocalInferenceBridge", () => {
    it("returns a validated local response and consumes the request contract", async () => {
        const fetcher = healthyThen(Response.json(localResponse));

        await expect(bridge(fetcher).infer(request)).resolves.toEqual({ route: "local", response: localResponse });
        expect(fetcher).toHaveBeenLastCalledWith(
            "http://127.0.0.1:11434/inference",
            expect.objectContaining({ method: "POST", body: JSON.stringify(request) }),
        );
    });

    it("accepts a healthy local runtime at the exact memory cap", async () => {
        const fetcher = vi
            .fn<typeof fetch>()
            .mockResolvedValue(Response.json({ ok: true, memoryBytes: config.maxMemoryBytes }));

        await expect(bridge(fetcher).health()).resolves.toEqual({
            status: "ready",
            memoryBytes: config.maxMemoryBytes,
        });
    });

    it("routes an unavailable endpoint through the configured fallback", async () => {
        const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed: ECONNREFUSED"));
        const fallback = vi.fn<LocalInferenceFallback>().mockResolvedValue(fallbackResponse);

        await expect(bridge(fetcher, fallback).infer(request)).resolves.toEqual({
            route: "cloud",
            response: fallbackResponse,
            fallbackReason: "local-unhealthy",
        });
        expect(fallback).toHaveBeenCalledWith(request, undefined);
    });

    it("routes a remote fallback for memory-cap failures", async () => {
        const fetcher = vi
            .fn<typeof fetch>()
            .mockResolvedValue(Response.json({ ok: true, memoryBytes: config.maxMemoryBytes + 1 }));
        const fallback = vi.fn<LocalInferenceFallback>().mockResolvedValue(fallbackResponse);

        await expect(bridge(fetcher, fallback, { fallback: "remote" }).infer(request)).resolves.toEqual({
            route: "remote",
            response: fallbackResponse,
            fallbackReason: "memory-cap",
        });
    });

    it.each([
        ["null request", null],
        ["undefined request", undefined],
        ["empty id", { ...request, id: "" }],
        ["empty model", { ...request, model: "" }],
        ["missing messages", { ...request, messages: undefined }],
        ["empty messages", { ...request, messages: [] }],
        ["bad role", { ...request, messages: [{ role: "tool", content: "x" }] }],
        ["empty content", { ...request, messages: [{ role: "user", content: "" }] }],
    ])("rejects a malformed request: %s", async (_name, invalidRequest) => {
        const fetcher = vi.fn<typeof fetch>();
        await expect(bridge(fetcher).infer(invalidRequest as LocalInferenceRequest)).rejects.toMatchObject({
            code: "invalid-request",
        });
        expect(fetcher).not.toHaveBeenCalled();
    });

    it.each([400, 401, 422])("does not forward a request rejected with HTTP %s", async (status) => {
        const fetcher = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(Response.json({ ok: true, memoryBytes: 1 }))
            .mockResolvedValueOnce(new Response("rejected", { status }));
        const fallback = vi.fn<LocalInferenceFallback>().mockResolvedValue(fallbackResponse);

        await expect(bridge(fetcher, fallback).infer(request)).rejects.toMatchObject({
            code: "local-rejected",
        });
        expect(fallback).not.toHaveBeenCalled();
    });

    it("falls back on an unhealthy local HTTP 500 response", async () => {
        const fetcher = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(Response.json({ ok: true, memoryBytes: 1 }))
            .mockResolvedValueOnce(new Response("unavailable", { status: 500 }));
        const fallback = vi.fn<LocalInferenceFallback>().mockResolvedValue(fallbackResponse);

        await expect(bridge(fetcher, fallback).infer(request)).resolves.toMatchObject({
            route: "cloud",
            fallbackReason: "local-unhealthy",
        });
        expect(fallback).toHaveBeenCalledOnce();
    });

    it.each([
        ["malformed JSON", new Response("{")],
        ["missing content", Response.json({ id: request.id, model: request.model })],
        ["wrong model type", Response.json({ ...localResponse, model: 42 })],
        ["empty id", Response.json({ ...localResponse, id: "" })],
        ["primitive", Response.json(true)],
    ])("falls back for a malformed local response: %s", async (_name, response) => {
        const fallback = vi.fn<LocalInferenceFallback>().mockResolvedValue(fallbackResponse);

        await expect(bridge(healthyThen(response), fallback).infer(request)).resolves.toEqual({
            route: "cloud",
            response: fallbackResponse,
            fallbackReason: "invalid-local-response",
        });
    });

    it("rejects malformed fallback output with a structured error", async () => {
        const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("offline"));
        const fallback = vi
            .fn<LocalInferenceFallback>()
            .mockResolvedValue({ bad: true } as unknown as LocalInferenceResponse);

        await expect(bridge(fetcher, fallback).infer(request)).rejects.toMatchObject({ code: "invalid-response" });
    });

    it("does not silently swallow local unavailability without a fallback client", async () => {
        const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("offline"));
        await expect(bridge(fetcher).infer(request)).rejects.toEqual(
            expect.objectContaining<Partial<LocalInferenceError>>({
                code: "local-unavailable",
                name: "LocalInferenceError",
            }),
        );
    });

    it("falls back when health request stalls", async () => {
        vi.useFakeTimers();
        try {
            const fetcher = vi.fn<typeof fetch>().mockImplementation((_url, init) => abortedPromise(init?.signal));
            const fallback = vi.fn<LocalInferenceFallback>().mockResolvedValue(fallbackResponse);
            const result = bridge(fetcher, fallback).infer(request);

            await vi.advanceTimersByTimeAsync(config.healthTimeoutMs);
            await expect(result).resolves.toMatchObject({ route: "cloud", fallbackReason: "timeout" });
        } finally {
            vi.useRealTimers();
        }
    });

    it("enforces the inference timeout across body consumption", async () => {
        vi.useFakeTimers();
        try {
            const stalledBody = new Response(new ReadableStream({ start: () => undefined }), { status: 200 });
            const fetcher = vi
                .fn<typeof fetch>()
                .mockResolvedValueOnce(Response.json({ ok: true, memoryBytes: 1 }))
                .mockResolvedValueOnce(stalledBody);
            const fallback = vi.fn<LocalInferenceFallback>().mockResolvedValue(fallbackResponse);
            const result = bridge(fetcher, fallback).infer(request);

            await vi.advanceTimersByTimeAsync(config.requestTimeoutMs);
            await expect(result).resolves.toMatchObject({ route: "cloud", fallbackReason: "timeout" });
        } finally {
            vi.useRealTimers();
        }
    });

    it("preserves decision-only route fallback when no fallback client is configured", async () => {
        const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("offline"));

        await expect(bridge(fetcher).route(request)).resolves.toEqual({
            route: "cloud",
            reason: "local-unhealthy",
        });
    });

    it("classifies a body transport failure as local-unhealthy", async () => {
        const bodyError = new TypeError("terminated");
        const response = vi.spyOn(Response.prototype, "json");
        response.mockRejectedValueOnce(bodyError);
        const fallback = vi.fn<LocalInferenceFallback>().mockResolvedValue(fallbackResponse);

        try {
            await expect(bridge(healthyThen(Response.json({})), fallback).infer(request)).resolves.toMatchObject({
                route: "cloud",
                fallbackReason: "local-unhealthy",
            });
        } finally {
            response.mockRestore();
        }
    });

    it("cancels instead of falling back when the caller aborts", async () => {
        const controller = new AbortController();
        const fetcher = vi.fn<typeof fetch>().mockImplementation((_url, init) => abortedPromise(init?.signal));
        const fallback = vi.fn<LocalInferenceFallback>().mockResolvedValue(fallbackResponse);
        const result = bridge(fetcher, fallback).infer(request, controller.signal);

        controller.abort(new Error("caller stopped"));
        await expect(result).rejects.toMatchObject({ code: "cancelled" });
        expect(fallback).not.toHaveBeenCalled();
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
        expect(() => bridge(vi.fn<typeof fetch>(), undefined, overrides)).toThrow();
    });
});

function abortedPromise(signal: AbortSignal | null | undefined): Promise<Response> {
    return new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
    });
}
