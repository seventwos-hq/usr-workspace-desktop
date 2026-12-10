/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { useState, type ReactNode } from "react";
import type { CanvasViewProps } from "../registry/CanvasTabRegistry";
import type { Plan } from "../store/PlansSequencerAdapter";

const EMPTY_PLANS: Plan[] = [];

export function PlansView({ plans = EMPTY_PLANS, onMutate }: CanvasViewProps): ReactNode {
    const [name, setName] = useState("");
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string>();
    const mutate = async (mutation: Parameters<NonNullable<CanvasViewProps["onMutate"]>>[0]): Promise<void> => {
        if (!onMutate) return;
        setPending(true);
        setError(undefined);
        try {
            await onMutate(mutation);
            if (mutation.kind === "plan.create") setName("");
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : "The plan could not be saved.");
        } finally {
            setPending(false);
        }
    };
    const create = (): void => {
        if (name.trim()) void mutate({ kind: "plan.create", planId: crypto.randomUUID(), name: name.trim() });
    };
    return (
        <section className="seventwos-plans">
            <header>
                <p>WORKSPACE CANVAS</p>
                <h1>Plans</h1>
                <span>Private workspace planning</span>
            </header>
            <div className="seventwos-plans__card">
                <h2>Persisted workspace plans</h2>
                {onMutate && (
                    <>
                        <label>
                            New plan
                            <input
                                aria-label="New plan name"
                                value={name}
                                disabled={pending}
                                onChange={(event) => setName(event.target.value)}
                            />
                        </label>
                        <button type="button" disabled={pending || !name.trim()} onClick={create}>
                            Create plan
                        </button>
                    </>
                )}
                {plans.map((plan: Plan) => (
                    <article key={plan.id}>
                        <h3>{plan.name}</h3>
                        <span>{plan.status}</span>
                        {onMutate && plan.status === "proposed" && (
                            <button
                                type="button"
                                disabled={pending}
                                onClick={() =>
                                    void mutate({ kind: "plan.status.set", planId: plan.id, status: "active" })
                                }
                            >
                                Activate {plan.name}
                            </button>
                        )}
                        {onMutate && plan.status === "active" && (
                            <button
                                type="button"
                                disabled={pending}
                                onClick={() =>
                                    void mutate({ kind: "plan.status.set", planId: plan.id, status: "superseded" })
                                }
                            >
                                Supersede {plan.name}
                            </button>
                        )}
                    </article>
                ))}
                {error && <p role="alert">{error}</p>}
            </div>
        </section>
    );
}
export default PlansView;
