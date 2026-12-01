/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import type { CanvasDataAdapter } from "./CanvasStore";
import type { Task } from "./TaskSchema";
export const TASK_STATE_EVENT = "com.seventwos.workspace.tasks";
export interface MatrixRoomStateSource {
    getStateEvent(type: string): unknown;
    sendStateEvent?(type: string, content: unknown): unknown;
}
export class MatrixRoomStateAdapter implements CanvasDataAdapter {
    public constructor(private readonly room: MatrixRoomStateSource) {}
    public load(): unknown {
        const state = this.room.getStateEvent(TASK_STATE_EVENT);
        if (typeof state !== "object" || state === null || Array.isArray(state)) return { tasks: [] };
        return state;
    }
    public save(tasks: Task[]): void | Promise<void> {
        return this.room.sendStateEvent?.(TASK_STATE_EVENT, { tasks }) as void | Promise<void>;
    }
}
