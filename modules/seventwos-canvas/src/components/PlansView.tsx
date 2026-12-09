/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import type { ReactNode } from "react";
import type { CanvasViewProps } from "../registry/CanvasTabRegistry";
export function PlansView(_props: CanvasViewProps): ReactNode {
    return <section className="seventwos-plans"><header><p>WORKSPACE CANVAS</p><h1>Plans</h1><span>Private workspace planning</span></header><div className="seventwos-plans__card"><strong>Current plan</strong><p>Review delivery goals in Overview, organise work in Kanban, and follow milestones in Gantt.</p></div></section>;
}
export default PlansView;
