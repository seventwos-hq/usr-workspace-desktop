/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
    safeScreenshotSrc,
    WebAccessError,
    type WebAccessDecision,
    type WebAccessJob,
} from "../webaccess/WebAccessClient";
import "../webaccess/webaccess.css";

export interface WebAccessViewClient {
    getJob(id: string): Promise<WebAccessJob>;
    submitDecision(job: WebAccessJob, decision: WebAccessDecision): Promise<WebAccessJob>;
}
interface Props {
    capabilities?: string[];
    jobId?: string;
    initialJob?: WebAccessJob;
    client: WebAccessViewClient;
    pollIntervalMs?: number;
    theme?: "light" | "dark";
}
const terminalStates = new Set<WebAccessJob["state"]>(["succeeded", "failed", "timed_out", "cancelled"]);
const bytes = (value: number): string => `${(value / 1024 / 1024).toFixed(1)} MB`;
function artifactEntries(artifacts: string[]): Array<{ artifact: string; key: string }> {
    const occurrences = new Map<string, number>();
    return artifacts.map((artifact) => {
        const occurrence = occurrences.get(artifact) ?? 0;
        occurrences.set(artifact, occurrence + 1);
        return { artifact, key: `${artifact}:${occurrence}` };
    });
}
function StateBlock({ title, children }: { title: string; children?: ReactNode }): ReactNode {
    return (
        <div className="webaccess-state">
            <h2>{title}</h2>
            {children}
        </div>
    );
}
function Sources({ sources }: { sources: WebAccessJob["sources"] }): ReactNode {
    return (
        <ul className="webaccess-sources">
            {sources.map((source) => (
                <li key={source.id}>
                    {source.title && <span>{source.title}</span>}
                    <code>{source.url}</code>
                </li>
            ))}
        </ul>
    );
}

function formatResetAt(value: string): string {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "Reset time unavailable" : `Resets ${date.toLocaleString()}`;
}

const defaultCapabilities: string[] = [];

export function WebAccessView({
    capabilities = defaultCapabilities,
    jobId,
    initialJob,
    client,
    pollIntervalMs = 5000,
    theme = "light",
}: Props): ReactNode {
    const enabled = capabilities.includes("web_access");
    const [job, setJob] = useState<WebAccessJob | undefined>(initialJob);
    const [error, setError] = useState<WebAccessError>();
    const [busy, setBusy] = useState(false);
    const decisionLock = useRef(false);
    const requestOrder = useRef(0);
    const mounted = useRef(true);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            requestOrder.current += 1;
        };
    }, []);
    const load = useCallback(async (): Promise<void> => {
        if (!enabled || !jobId || decisionLock.current) return;
        const request = ++requestOrder.current;
        if (decisionLock.current) return;
        try {
            const nextJob = await client.getJob(jobId);
            if (!mounted.current || request !== requestOrder.current) return;
            setJob(nextJob);
            setError(undefined);
        } catch (cause) {
            if (!mounted.current || request !== requestOrder.current) return;
            setError(cause instanceof WebAccessError ? cause : new WebAccessError("WebAccess is unavailable."));
        }
    }, [client, enabled, jobId]);
    useEffect(() => {
        if (!enabled || !jobId) return;
        void load();
    }, [enabled, jobId, load]);
    useEffect(() => {
        if (!enabled || !jobId || !pollIntervalMs || (job?.state && terminalStates.has(job.state))) return;
        const timer = window.setInterval(() => void load(), pollIntervalMs);
        return () => window.clearInterval(timer);
    }, [enabled, jobId, job?.state, load, pollIntervalMs]);
    const decide = async (decision: WebAccessDecision): Promise<void> => {
        if (!job || decisionLock.current || job.state !== "waiting_approval") return;
        decisionLock.current = true;
        // Invalidate every poll already in flight; none may overwrite the decision result.
        requestOrder.current += 1;
        setBusy(true);
        try {
            setJob(await client.submitDecision(job, decision));
            setError(undefined);
        } catch (cause) {
            setError(
                cause instanceof WebAccessError ? cause : new WebAccessError("The decision could not be submitted."),
            );
        } finally {
            setBusy(false);
            decisionLock.current = false;
        }
    };
    const rootClass = `webaccess-view webaccess-view--${theme}`;
    if (!enabled)
        return (
            <section className={rootClass}>
                <div role="status" className="webaccess-disabled">
                    <h1>WebAccess</h1>
                    <p>Web access is not provisioned for this workspace.</p>
                </div>
            </section>
        );
    if (error && (error.status === 403 || error.status === 503))
        return (
            <section className={rootClass}>
                <div role="status" className="webaccess-disabled">
                    <h1>WebAccess</h1>
                    <p>
                        WebAccess is not available.{" "}
                        {error.status === 403 ? "Check workspace provisioning." : "Try again later."}
                    </p>
                </div>
            </section>
        );
    if (!job)
        return (
            <section className={rootClass}>
                <div role="status" className="webaccess-loading">
                    <h1>WebAccess</h1>
                    <p>{error?.message ?? "Loading protected web access…"}</p>
                </div>
            </section>
        );
    const result = job.result;
    return (
        <section className={rootClass} aria-busy={busy}>
            <header className="webaccess-header">
                <div>
                    <p className="webaccess-eyebrow">Protected overlay</p>
                    <h1>WebAccess</h1>
                </div>
                <span className={`webaccess-badge webaccess-badge--${job.state}`}>
                    {job.state.replaceAll("_", " ")}
                </span>
            </header>
            {error && (
                <div role="alert" className="webaccess-error">
                    {error.message}
                </div>
            )}
            {job.state === "queued" && (
                <StateBlock title="Web access is queued">
                    <p>Queue position {job.queue.position}</p>
                </StateBlock>
            )}
            {job.state === "running" && (
                <StateBlock title="Web access is running">
                    <p>
                        Queue position {job.queue.position}. The request is being processed inside the protected
                        overlay.
                    </p>
                </StateBlock>
            )}
            {(job.state === "queued" || job.state === "running") && (
                <div className="webaccess-quota">
                    <strong>{job.quota.remainingToday} remaining today</strong>
                    <span>{formatResetAt(job.quota.resetAt)}</span>
                </div>
            )}
            {job.state === "waiting_approval" && (
                <StateBlock title="Your approval is required">
                    <p>Review the pending action before any external page is opened.</p>
                    <div className="webaccess-action-details">
                        <p>
                            <strong>Operation</strong>
                            <span>{job.pendingAction?.operation ?? job.operation}</span>
                        </p>
                        <p>
                            <strong>Action hash</strong>
                            <code>{job.pendingActionHash}</code>
                        </p>
                        {safeScreenshotSrc(job.preSubmitScreenshot) && (
                            <div>
                                <strong>Pre-submit screenshot</strong>
                                <img
                                    className="webaccess-presubmit-screenshot"
                                    src={safeScreenshotSrc(job.preSubmitScreenshot)}
                                    alt="Pre-submit screenshot"
                                />
                            </div>
                        )}
                    </div>
                    <div className="webaccess-actions">
                        <button
                            type="button"
                            className="webaccess-button webaccess-button--approve"
                            disabled={busy}
                            onClick={() => void decide("approve")}
                        >
                            Approve
                        </button>
                        <button
                            type="button"
                            className="webaccess-button"
                            disabled={busy}
                            onClick={() => void decide("deny")}
                        >
                            Deny
                        </button>
                        <button
                            type="button"
                            className="webaccess-button webaccess-button--quiet"
                            disabled={busy}
                            onClick={() => void decide("cancel")}
                        >
                            Cancel
                        </button>
                    </div>
                </StateBlock>
            )}
            {terminalStates.has(job.state) && (
                <StateBlock
                    title={
                        job.state === "succeeded"
                            ? "Web access completed"
                            : `Web access ${job.state.replaceAll("_", " ")}`
                    }
                >
                    <p>{result?.summary ?? "The job has ended."}</p>
                    {result?.retryable && <p className="webaccess-retryable">This job can be retried.</p>}
                    {result && (
                        <>
                            <h3>Artifacts</h3>
                            <ul>
                                {artifactEntries(result.artifacts).map(({ artifact, key }) => (
                                    <li key={key}>{artifact}</li>
                                ))}
                            </ul>
                            <h3>Result sources</h3>
                            <Sources sources={result.sources} />
                        </>
                    )}
                </StateBlock>
            )}
            <div className="webaccess-grid">
                <section>
                    <h2>Visible sources</h2>
                    <Sources sources={job.pendingAction?.sources ?? job.sources} />
                </section>
                <section>
                    <h2>Limits</h2>
                    <dl className="webaccess-limits">
                        <div>
                            <dt>Maximum</dt>
                            <dd>{job.limits.maxSources} sources</dd>
                        </div>
                        <div>
                            <dt>Payload</dt>
                            <dd>{bytes(job.limits.maxBytes)}</dd>
                        </div>
                        <div>
                            <dt>Runtime</dt>
                            <dd>{job.limits.maxRuntimeSeconds} seconds</dd>
                        </div>
                    </dl>
                </section>
            </div>
        </section>
    );
}
