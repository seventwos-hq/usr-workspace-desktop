/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import type { ReactNode } from "react";
import type { Task } from "../store/TaskSchema";
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = 86400000;
const EMPTY_TASKS: Task[] = [];
const DEFAULT_START_DATE = "2026-01-01";
export function ganttBarPosition(start: string, end: string, year: number): { left: string; width: string } {
    const yearStart = Date.UTC(year, 0, 1);
    const yearEnd = Date.UTC(year + 1, 0, 1);
    const startTime = Math.max(Date.parse(`${start}T00:00:00Z`), yearStart);
    const endTime = Math.min(Date.parse(`${end}T00:00:00Z`) + day, yearEnd);
    const percent = (value: number): string =>
        `${Math.max(0, Math.min(100, (value / (yearEnd - yearStart)) * 100)).toFixed(0)}%`;
    return { left: percent(startTime - yearStart), width: percent(Math.max(0, endTime - startTime)) };
}
interface Props {
    tasks?: Task[];
    projectName?: string;
    projectManager?: string;
    startDate?: string;
}
export function GanttView({
    tasks = EMPTY_TASKS,
    projectName = "Workspace plan",
    projectManager = "Unassigned",
    startDate = DEFAULT_START_DATE,
}: Props): ReactNode {
    const year = Number(startDate.slice(0, 4));
    const rows = tasks.flatMap((parent) => [
        parent,
        ...(parent.children ?? []).map((child) => ({ ...child, parentId: parent.id })),
    ]);
    return (
        <section className="seventwos-gantt" aria-label="Gantt chart">
            <div className="seventwos-gantt__meta">
                {[
                    ["PROJECT NAME", projectName],
                    ["PROJECT MANAGER", projectManager],
                    ["START DATE", startDate],
                ].map(([label, value]) => (
                    <div key={label}>
                        <span>{label}</span>
                        <strong>{value}</strong>
                    </div>
                ))}
            </div>
            <div className="seventwos-gantt__scroll">
                <div className="seventwos-gantt__table">
                    <div className="seventwos-gantt__quarter">
                        <span style={{ gridColumn: "1 / span 3" }}>Q1</span>
                        <span style={{ gridColumn: "4 / span 3" }}>Q2</span>
                        <span style={{ gridColumn: "7 / span 3" }}>Q3</span>
                        <span style={{ gridColumn: "10 / span 3" }}>Q4</span>
                    </div>
                    <div className="seventwos-gantt__months">
                        {months.map((month, i) => (
                            <span className={i % 2 ? "is-alt" : ""} key={month}>
                                {month}
                            </span>
                        ))}
                    </div>
                    {rows.map((item, index) => (
                        <div className="seventwos-gantt__row" key={`${item.parentId ?? "root"}-${item.id}`}>
                            <div className="seventwos-gantt__task sticky-task">
                                {!item.parentId && <b>{item.id}</b>}
                                <span>{item.name}</span>
                                <small>{item.assignee}</small>
                                <time>{item.start}</time>
                                <time>{item.end}</time>
                                <em>{item.duration}d</em>
                            </div>
                            <div className="seventwos-gantt__timeline">
                                {months.map((month) => (
                                    <i key={month} />
                                ))}
                                <span
                                    data-testid={`gantt-bar-${item.id}`}
                                    data-tone={index % 3}
                                    className={`seventwos-gantt__bar tone-${index % 3}`}
                                    style={ganttBarPosition(item.start, item.end, year)}
                                />
                            </div>
                            <div className="seventwos-gantt__status sticky-status">{item.status}</div>
                        </div>
                    ))}
                </div>
            </div>
        </section>
    );
}
export default GanttView;
