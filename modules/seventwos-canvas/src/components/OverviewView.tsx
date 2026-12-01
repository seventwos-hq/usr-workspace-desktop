/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import type { ReactNode } from "react";
import type { Task } from "../store/TaskSchema";
const EMPTY_TASKS: Task[] = [];
export function OverviewView({ tasks = EMPTY_TASKS }: { tasks?: Task[] }): ReactNode {
    const cards = [
        { label: "In Progress", count: tasks.filter((t) => t.status === "In Progress").length },
        { label: "On Hold", count: tasks.filter((t) => t.status === "On Hold").length },
        { label: "Completed", count: tasks.filter((t) => t.status === "Completed").length },
    ];
    return (
        <section className="seventwos-overview">
            <header>
                <p>WORKSPACE CANVAS</p>
                <h1>Delivery overview</h1>
                <span>{tasks.length} active tasks</span>
            </header>
            <div className="seventwos-overview__metrics">
                {cards.map((card) => (
                    <article key={card.label}>
                        <strong>{card.count}</strong>
                        <span>{card.label}</span>
                    </article>
                ))}
            </div>
            <div className="seventwos-overview__empty">
                <b>Management Services</b>
                <p>Select Kanban or Gantt to review the current workspace plan.</p>
            </div>
        </section>
    );
}
export default OverviewView;
