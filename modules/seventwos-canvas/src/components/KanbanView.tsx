/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import type { ReactNode } from "react";
import type { Task } from "../store/TaskSchema";
const EMPTY_TASKS: Task[] = [];
const columns = ["Backlog", "Approved", "In Progress", "Review", "Done"] as const;
interface Props {
    tasks?: Task[];
    api?: { composer?: { insertPlaintextIntoComposer: (text: string, view: { view: "room" }) => void } };
    onInsertTask?: (text: string) => void;
}
export function KanbanView({ tasks = EMPTY_TASKS, api, onInsertTask }: Props): ReactNode {
    const insert = (item: Task): void => {
        const text = `@management-services Task ${item.id}: ${item.name}`;
        if (api?.composer) api.composer.insertPlaintextIntoComposer(text, { view: "room" });
        else onInsertTask?.(text);
    };
    return (
        <section className="seventwos-kanban" aria-label="Kanban board">
            {columns.map((column) => (
                <div className="seventwos-kanban__column" key={column}>
                    <header>
                        <span>{column}</span>
                        <span>{tasks.filter((task) => task.kanbanColumn === column).length}</span>
                    </header>
                    <div className="seventwos-kanban__cards">
                        {tasks
                            .filter((task) => task.kanbanColumn === column)
                            .map((item) => (
                                <button
                                    type="button"
                                    className="seventwos-kanban__card"
                                    key={item.id}
                                    onClick={() => insert(item)}
                                >
                                    <strong>{item.name}</strong>
                                    <span>
                                        TASK {item.id} · {item.status}
                                    </span>
                                    <span>{item.assignee}</span>
                                    <small>{item.duration} days</small>
                                </button>
                            ))}
                    </div>
                </div>
            ))}
        </section>
    );
}
export default KanbanView;
