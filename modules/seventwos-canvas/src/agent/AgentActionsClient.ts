/*
Copyright 2025 New Vector Ltd.
SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/
import { z } from "zod";
export const agentActionStatuses = ["proposed", "waiting", "approved", "running", "succeeded", "failed", "cancelled"] as const;
export type AgentActionStatus = (typeof agentActionStatuses)[number];
const safeUrl = (): z.ZodString => z.string().url().refine((value) => /^https?:$/i.test(new URL(value).protocol), "Only HTTP(S) URLs are allowed");
const actionSchema = z.object({
    id: z.string().min(1), agent: z.string().min(1), title: z.string().min(1), description: z.string().default(""),
    status: z.enum(agentActionStatuses), result: z.string().optional(),
    source: z.object({ label: z.string().min(1), url: safeUrl().optional() }).optional(),
    artifacts: z.array(z.object({ label: z.string().min(1), url: safeUrl() })).default([]),
});
export type AgentAction = z.infer<typeof actionSchema>;
export type AgentActionCommand = "approve" | "cancel";
export type AgentFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
export interface AgentActionsClientOptions { baseUrl?: string; accessToken: () => string | undefined | Promise<string | undefined>; fetcher?: AgentFetcher; timeoutMs?: number }
export class AgentActionsError extends Error {
    public constructor(message: string, public readonly status?: number, public readonly timedOut = false) { super(message); this.name = "AgentActionsError"; }
}
function failure(status: number): AgentActionsError {
    if (status === 403) return new AgentActionsError("Your role cannot approve or cancel agent actions.", status);
    if (status === 401) return new AgentActionsError("Sign in again to manage agent actions.", status);
    return new AgentActionsError("The agent action could not be updated. Refresh to confirm its status; no success is assumed.", status);
}
export class AgentActionsClient {
    private readonly baseUrl: string; private readonly fetcher: AgentFetcher; private readonly keys = new Map<string, string>();
    public constructor(private readonly options: AgentActionsClientOptions) {
        this.baseUrl = (options.baseUrl ?? "/api/agent-actions").replace(/\/$/, "");
        this.fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
    }
    public async list(): Promise<AgentAction[]> {
        const data = await this.request("");
        const parsed = z.union([z.object({ actions: z.array(actionSchema) }), z.array(actionSchema)]).safeParse(data);
        if (!parsed.success) throw new AgentActionsError("The workspace returned an invalid agent action list.");
        return Array.isArray(parsed.data) ? parsed.data : parsed.data.actions;
    }
    public async command(id: string, command: AgentActionCommand): Promise<AgentAction> {
        const keyName = `${id}:${command}`;
        const key = this.keys.get(keyName) ?? globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
        this.keys.set(keyName, key);
        const data = await this.request(`/${encodeURIComponent(id)}/${command}`, {
            method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify({ command }),
        });
        const parsed = actionSchema.safeParse(data);
        if (!parsed.success || parsed.data.id !== id) throw new AgentActionsError("The agent action response was invalid. Refresh to confirm its status.");
        this.keys.delete(keyName); return parsed.data;
    }
    private async request(path: string, init: RequestInit = {}): Promise<unknown> {
        const token = await this.options.accessToken();
        if (!token?.trim()) throw new AgentActionsError("Sign in again to manage agent actions.", 401);
        const headers = new Headers(init.headers); headers.set("Authorization", `Bearer ${token}`); headers.set("Accept", "application/json");
        const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 10_000);
        const abort = (): void => controller.abort(); init.signal?.addEventListener("abort", abort, { once: true });
        try {
            const response = await this.fetcher(`${this.baseUrl}${path}`, { ...init, headers, signal: controller.signal });
            if (!response.ok) throw failure(response.status);
            return JSON.parse((await response.text()) || "null");
        } catch (error) {
            if (error instanceof AgentActionsError) throw error;
            if (controller.signal.aborted) throw new AgentActionsError("The agent action timed out. Refresh to confirm its status; no success is assumed.", undefined, true);
            if (error instanceof SyntaxError) throw new AgentActionsError("The workspace returned an unreadable agent action response.");
            throw new AgentActionsError("Agent actions could not connect. No changes were confirmed.");
        } finally { clearTimeout(timer); init.signal?.removeEventListener("abort", abort); }
    }
}
