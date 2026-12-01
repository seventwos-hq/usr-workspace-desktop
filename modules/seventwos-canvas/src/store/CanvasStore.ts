/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { TaskStateSchema, type Task } from "./TaskSchema";
export { task, type Task } from "./TaskSchema";
export interface CanvasDataAdapter {
    load(): Promise<unknown> | unknown;
    save?(tasks: Task[]): Promise<void> | void;
}
export class InMemorySeedAdapter implements CanvasDataAdapter {
    public constructor(private readonly tasks: unknown[] = []) {}
    public load(): unknown {
        return { tasks: this.tasks };
    }
}
export class CanvasStore {
    public tasks: Task[] = [];
    public constructor(private readonly adapter: CanvasDataAdapter) {}
    public async load(): Promise<void> {
        try {
            const parsed = TaskStateSchema.safeParse(await this.adapter.load());
            this.tasks = parsed.success ? parsed.data.tasks : [];
        } catch {
            this.tasks = [];
        }
    }
    public async save(): Promise<void> {
        await this.adapter.save?.(this.tasks);
    }
    public get summary(): { completed: number; inProgress: number; onHold: number; delayed: number } {
        return {
            completed: this.tasks.filter((t) => t.status === "Completed").length,
            inProgress: this.tasks.filter((t) => t.status === "In Progress").length,
            onHold: this.tasks.filter((t) => t.status === "On Hold").length,
            delayed: this.tasks.filter((t) => t.status === "Delayed").length,
        };
    }
}
export { TaskStateSchema };
export { CanvasStore as default };

export { MatrixRoomStateAdapter } from "./MatrixRoomStateAdapter";
