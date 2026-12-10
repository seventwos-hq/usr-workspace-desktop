/*
Copyright 2025 New Vector Ltd.
SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
    AgentActionsClient,
    AgentActionsError,
    type AgentAction,
    type AgentActionCommand,
} from "../agent/AgentActionsClient";

export interface AgentActionsViewProps {
    getAccessToken: () => string | undefined | Promise<string | undefined>;
    client?: AgentActionsClient;
}
export function AgentActionsView({ getAccessToken, client: suppliedClient }: AgentActionsViewProps): ReactNode {
    const client = useMemo(
        () => suppliedClient ?? new AgentActionsClient({ accessToken: getAccessToken }),
        [getAccessToken, suppliedClient],
    );
    const [actions, setActions] = useState<AgentAction[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState<string>();
    const [actionErrors, setActionErrors] = useState<Record<string, string>>({});
    const mounted = useRef(true);
    const busyRef = useRef<string | undefined>(undefined);
    const load = useCallback(async (): Promise<void> => {
        setLoading(true);
        setError("");
        try {
            const next = await client.list();
            if (mounted.current) setActions(next);
        } catch (cause) {
            if (mounted.current)
                setError(cause instanceof Error ? cause.message : "Agent actions could not be loaded.");
        } finally {
            if (mounted.current) setLoading(false);
        }
    }, [client]);
    useEffect(() => {
        mounted.current = true;
        void load();
        return () => {
            mounted.current = false;
        };
    }, [load]);
    const command = async (action: AgentAction, operation: AgentActionCommand): Promise<void> => {
        const operationKey = `${action.id}:${operation}`;
        if (busyRef.current) return;
        busyRef.current = operationKey;
        setBusy(operationKey);
        setActionErrors((current) => ({ ...current, [action.id]: "" }));
        try {
            const confirmed = await client.command(action.id, operation);
            if (mounted.current)
                setActions((current) => current.map((item) => (item.id === confirmed.id ? confirmed : item)));
        } catch (cause) {
            const message =
                cause instanceof AgentActionsError
                    ? cause.message
                    : "The action could not be updated. No success is assumed.";
            if (mounted.current) setActionErrors((current) => ({ ...current, [action.id]: message }));
        } finally {
            busyRef.current = undefined;
            if (mounted.current) setBusy(undefined);
        }
    };
    return (
        <section className="seventwos-agents" aria-labelledby="seventwos-agents-title">
            <header>
                <div>
                    <p className="seventwos-agents__eyebrow">AGENT ACTIVITY</p>
                    <h2 id="seventwos-agents-title">Review agent actions</h2>
                </div>
                <button
                    type="button"
                    className="seventwos-agents__refresh"
                    onClick={() => void load()}
                    disabled={loading}
                >
                    Refresh
                </button>
            </header>
            {loading && (
                <p className="seventwos-agents__loading" role="status">
                    Discovering workspace agents…
                </p>
            )}
            {error && (
                <div role="alert">
                    <p>{error}</p>
                    <button type="button" onClick={() => void load()}>
                        Retry
                    </button>
                </div>
            )}
            {!loading && !error && actions.length === 0 && (
                <p className="seventwos-agents__loading">No agent actions need review.</p>
            )}
            <div className="seventwos-agents__list">
                {actions.map((action) => (
                    <article className="seventwos-agent-action" key={action.id}>
                        <div className="seventwos-agent-action__topline">
                            <span>{action.agent}</span>
                            <span
                                className={`seventwos-agent-action__status seventwos-agent-action__status--${action.status}`}
                            >
                                {action.status}
                            </span>
                        </div>
                        <h3>{action.title}</h3>
                        {action.description && <p>{action.description}</p>}
                        {(action.result || action.source || action.artifacts.length > 0) && (
                            <div className="seventwos-agent-action__result">
                                {action.result && (
                                    <p>
                                        <strong>Result:</strong> {action.result}
                                    </p>
                                )}
                                {action.source && (
                                    <p>
                                        <strong>Source:</strong>{" "}
                                        {action.source.url ? (
                                            <a href={action.source.url} target="_blank" rel="noreferrer">
                                                {action.source.label}
                                            </a>
                                        ) : (
                                            action.source.label
                                        )}
                                    </p>
                                )}
                                {action.artifacts.length > 0 && (
                                    <p>
                                        <strong>Artifacts:</strong>{" "}
                                        {action.artifacts.map((artifact, index) => (
                                            <span key={artifact.url}>
                                                {index > 0 && ", "}
                                                <a href={artifact.url} target="_blank" rel="noreferrer">
                                                    {artifact.label}
                                                </a>
                                            </span>
                                        ))}
                                    </p>
                                )}
                            </div>
                        )}
                        {actionErrors[action.id] && (
                            <p className="seventwos-agent-action__error" role="alert">
                                {actionErrors[action.id]}
                            </p>
                        )}
                        {(action.status === "proposed" ||
                            action.status === "waiting" ||
                            action.status === "approved" ||
                            action.status === "running") && (
                            <div className="seventwos-agent-action__buttons">
                                {(action.status === "proposed" || action.status === "waiting") && (
                                    <button
                                        type="button"
                                        className="seventwos-agent-action__approve"
                                        disabled={!!busy}
                                        onClick={() => void command(action, "approve")}
                                    >
                                        {busy === `${action.id}:approve` ? "Approving…" : "Approve"}
                                    </button>
                                )}
                                <button type="button" disabled={!!busy} onClick={() => void command(action, "cancel")}>
                                    {busy === `${action.id}:cancel` ? "Cancelling…" : "Cancel"}
                                </button>
                            </div>
                        )}
                    </article>
                ))}
            </div>
        </section>
    );
}
