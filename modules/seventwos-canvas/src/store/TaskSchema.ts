/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { z } from "zod";
export const TaskStatus = z.enum(["Completed", "In Progress", "On Hold", "Delayed"]);
export const KanbanColumn = z.enum(["Backlog", "Approved", "In Progress", "Review", "Done"]);
const DateString = z.iso.date();
export type Task = {
    id: string;
    name: string;
    assignee: string;
    start: string;
    end: string;
    duration: number;
    status: z.infer<typeof TaskStatus>;
    kanbanColumn: z.infer<typeof KanbanColumn>;
    parentId?: string;
    children: Task[];
};
const BaseTaskSchema: z.ZodType<Task> = z
    .object({
        id: z.string().min(1),
        name: z.string().min(1),
        assignee: z.string().min(1),
        start: DateString,
        end: DateString,
        duration: z.number().int().nonnegative(),
        status: TaskStatus,
        kanbanColumn: KanbanColumn,
        parentId: z.string().optional(),
        children: z.array(z.lazy(() => BaseTaskSchema)).default([]),
    })
    .refine((value) => value.end >= value.start, { message: "Task end must not precede start" });
export const TaskSchema = BaseTaskSchema;
export const TaskStateSchema = z.object({ tasks: z.array(TaskSchema) });
export function task(input: Omit<Task, "duration" | "children"> & { duration?: number; children?: Task[] }): Task {
    const duration = input.duration ?? Math.round((Date.parse(input.end) - Date.parse(input.start)) / 86400000);
    return TaskSchema.parse({ ...input, duration, children: input.children ?? [] });
}
