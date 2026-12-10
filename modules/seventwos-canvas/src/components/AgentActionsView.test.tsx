/* Copyright 2025 New Vector Ltd. SPDX-License-Identifier: AGPL-3.0-only */
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AgentActionsClient, AgentActionsError, agentActionStatuses, type AgentAction } from "../agent/AgentActionsClient";
import { AgentActionsView } from "./AgentActionsView";

const action = (overrides: Partial<AgentAction> = {}): AgentAction => ({ id: "a1", agent: "Research agent", title: "Prepare launch brief", description: "Review and publish the brief.", status: "proposed", artifacts: [], ...overrides });
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
const clientWith = (body: unknown): AgentActionsClient => new AgentActionsClient({ accessToken: () => "token", fetcher: vi.fn().mockResolvedValue(json(body)) });

describe("AgentActionsView", () => {
    it.each(agentActionStatuses)("renders the %s lifecycle safely", async (status) => {
        render(<AgentActionsView getAccessToken={() => "token"} client={clientWith({ actions: [action({ status })] })} />);
        expect(await screen.findByText(status)).toBeInTheDocument();
        if (["succeeded", "failed", "cancelled"].includes(status)) {
            expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
            expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
        }
    });
    it("renders confirmed results, sources and artifacts inline", async () => {
        const completed = action({ status: "succeeded", result: "Brief published", source: { label: "Workspace brief", url: "https://example.com/source" }, artifacts: [{ label: "Brief PDF", url: "https://example.com/brief.pdf" }] });
        render(<AgentActionsView getAccessToken={() => "token"} client={clientWith([completed])} />);
        expect(await screen.findByText(/Brief published/)).toBeInTheDocument();
        expect(screen.getByRole("link", { name: "Workspace brief" })).toHaveAttribute("href", "https://example.com/source");
        expect(screen.getByRole("link", { name: "Brief PDF" })).toHaveAttribute("href", "https://example.com/brief.pdf");
    });
    it("shows role 403 and retains proposed status", async () => {
        const fetcher = vi.fn().mockResolvedValueOnce(json([action()])).mockResolvedValueOnce(json({}, 403));
        render(<AgentActionsView getAccessToken={() => "token"} client={new AgentActionsClient({ accessToken: () => "token", fetcher })} />);
        fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
        expect(await screen.findByRole("alert")).toHaveTextContent("Your role cannot approve or cancel agent actions.");
        expect(screen.getByText("proposed")).toBeInTheDocument();
    });
    it("sends one command for a double click and only applies the confirmed state", async () => {
        let resolveCommand!: (response: Response) => void;
        const pending = new Promise<Response>((resolve) => { resolveCommand = resolve; });
        const fetcher = vi.fn().mockResolvedValueOnce(json([action()])).mockReturnValueOnce(pending);
        render(<AgentActionsView getAccessToken={() => "token"} client={new AgentActionsClient({ accessToken: () => "token", fetcher })} />);
        const approve = await screen.findByRole("button", { name: "Approve" });
        fireEvent.click(approve);
        fireEvent.click(approve);
        await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
        resolveCommand(json(action({ status: "approved" })));
        expect(await screen.findByText("approved")).toBeInTheDocument();
        expect(screen.queryByText("succeeded")).not.toBeInTheDocument();
    });
    it("does not show success after server failure", async () => {
        const fetcher = vi.fn().mockResolvedValueOnce(json([action()])).mockResolvedValueOnce(json({}, 500));
        render(<AgentActionsView getAccessToken={() => "token"} client={new AgentActionsClient({ accessToken: () => "token", fetcher })} />);
        fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
        expect(await screen.findByRole("alert")).toHaveTextContent("Refresh to confirm its status; no success is assumed");
        expect(screen.getByText("proposed")).toBeInTheDocument();
    });
    it("rejects a valid-shaped confirmation for a different action", async () => {
        const fetcher = vi.fn().mockResolvedValueOnce(json([action(), action({ id: "a2", title: "Keep this action" })]))
            .mockResolvedValueOnce(json(action({ id: "a2", status: "approved" })));
        render(<AgentActionsView getAccessToken={() => "token"} client={new AgentActionsClient({ accessToken: () => "token", fetcher })} />);
        const approveButtons = await screen.findAllByRole("button", { name: "Approve" });
        fireEvent.click(approveButtons[0]);
        expect(await screen.findByRole("alert")).toHaveTextContent("The agent action response was invalid");
        expect(screen.getAllByText("proposed")).toHaveLength(2);
        expect(screen.getByText("Keep this action")).toBeInTheDocument();
    });
    it("allows cancellation and applies only confirmed state", async () => {
        const fetcher = vi.fn().mockResolvedValueOnce(json([action({ status: "approved" })])).mockResolvedValueOnce(json(action({ status: "cancelled" })));
        render(<AgentActionsView getAccessToken={() => "token"} client={new AgentActionsClient({ accessToken: () => "token", fetcher })} />);
        fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
        expect(await screen.findByText("cancelled")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
    });
});

describe("AgentActionsClient", () => {
    it("reuses an idempotency key for an uncertain retry", async () => {
        const fetcher = vi.fn().mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(json(action({ status: "approved" })));
        const client = new AgentActionsClient({ accessToken: () => "token", fetcher });
        await expect(client.command("a1", "approve")).rejects.toThrow("No changes were confirmed");
        await expect(client.command("a1", "approve")).resolves.toMatchObject({ status: "approved" });
        const first = fetcher.mock.calls[0][1]?.headers as Headers;
        const second = fetcher.mock.calls[1][1]?.headers as Headers;
        expect(second.get("Idempotency-Key")).toBe(first.get("Idempotency-Key"));
    });
    it("aborts a timeout and explicitly disclaims success", async () => {
        const fetcher = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
        }));
        const client = new AgentActionsClient({ accessToken: () => "token", fetcher, timeoutMs: 5 });
        await expect(client.command("a1", "approve")).rejects.toMatchObject({ timedOut: true, message: expect.stringContaining("no success is assumed") });
    });
    it("surfaces discovery failures rather than fabricating empty success", async () => {
        const client = new AgentActionsClient({ accessToken: () => "token", fetcher: vi.fn().mockResolvedValue(json({}, 500)) });
        await expect(client.list()).rejects.toBeInstanceOf(AgentActionsError);
    });
    it.each(["javascript:alert(1)", "data:text/html,hello"])("rejects non-HTTP navigation URL %s", async (url) => {
        const client = clientWith({ actions: [action({ source: { label: "Unsafe", url } })] });
        await expect(client.list()).rejects.toThrow("invalid agent action list");
    });
});
