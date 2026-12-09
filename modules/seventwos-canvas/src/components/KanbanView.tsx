/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { useState, type ReactNode } from "react";
import type { Task } from "../store/TaskSchema";
import type { PlansMutation } from "../store/PlansSequencerAdapter";
const EMPTY_TASKS: Task[] = [];
const columns = ["Backlog", "Approved", "In Progress", "Review", "Done"] as const;
interface Props {
    tasks?: Task[];
    api?: { composer?: { insertPlaintextIntoComposer: (text: string, view: { view: "room" }) => void } };
    onInsertTask?: (text: string) => void;
    onMutate?: (mutation: PlansMutation) => Promise<void>;
}
export function KanbanView({ tasks = EMPTY_TASKS, api, onInsertTask, onMutate }: Props): ReactNode {
    const [pending, setPending] = useState<string>();
    const [error, setError] = useState<string>();
    const move = async (item: Task, kanbanColumn: Task["kanbanColumn"]): Promise<void> => {
        if (!onMutate || kanbanColumn === item.kanbanColumn) return;
        setPending(item.id);
        setError(undefined);
        try {
            await onMutate({ kind: "task.column.set", taskId: item.id, kanbanColumn });
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : "The task could not be moved.");
        } finally {
            setPending(undefined);
        }
    };
    const insert = (item: Task): void => {
        const text = `@management-services Task ${item.id}: ${item.name}`;
        if (api?.composer) api.composer.insertPlaintextIntoComposer(text, { view: "room" });
        else onInsertTask?.(text);
    };
    return (
        <section className="seventwos-kanban" aria-label="Kanban board">
            {error && <p role="alert">{error}</p>}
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
                                <div key={item.id}>
                                    <button
                                        type="button"
                                        className="seventwos-kanban__card"
                                        onClick={() => insert(item)}
                                    >
                                        <strong>{item.name}</strong>
                                        <span>
                                            TASK {item.id} · {item.status}
                                        </span>
                                        <span>{item.assignee}</span>
                                        <small>{item.duration} days</small>
                                    </button>
                                    <select
                                        aria-label={`Move ${item.name}`}
                                        value={item.kanbanColumn}
                                        disabled={!onMutate || pending === item.id}
                                        onChange={(event) =>
                                            void move(item, event.target.value as Task["kanbanColumn"])
                                        }
                                    >
                                        {columns.map((value) => (
                                            <option key={value}>{value}</option>
                                        ))}
                                    </select>
                                </div>
                            ))}
                    </div>
                </div>
            ))}
        </section>
    );
}
export default KanbanView;
