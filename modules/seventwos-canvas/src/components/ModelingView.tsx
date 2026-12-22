/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import type { ReactNode } from "react";
import type { CanvasViewProps } from "../registry/CanvasTabRegistry";

export function ModelingView({ tier = "small" }: CanvasViewProps): ReactNode {
    const enterprise = tier === "enterprise";
    return (
        <section className="seventwos-modeling" aria-labelledby="seventwos-modeling-title">
            <div className="seventwos-modeling__card">
                <span className="seventwos-modeling__eyebrow">Enterprise</span>
                <h1 id="seventwos-modeling-title">{enterprise ? "Modeling" : "Modeling is an Enterprise feature"}</h1>
                {enterprise ? (
                    <p>Modeling tools are available on Enterprise. Workspace setup is not connected in this preview.</p>
                ) : (
                    <>
                        <p>Explore model scenarios and structured workspace analysis with Enterprise.</p>
                        <button
                            type="button"
                            onClick={() => window.dispatchEvent(new CustomEvent("seventwos:modeling-interest"))}
                        >
                            Request an Enterprise trial
                        </button>
                        <small>No plan change or billing action will be made.</small>
                    </>
                )}
            </div>
        </section>
    );
}
