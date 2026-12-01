/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it } from "vitest";
import { CanvasStore, InMemorySeedAdapter, MatrixRoomStateAdapter, task } from "./CanvasStore";

const validTask = task({
    id: "1",
    name: "Launch",
    assignee: "Alex",
    start: "2026-01-01",
    end: "2026-01-10",
    status: "In Progress",
    kanbanColumn: "In Progress",
});

describe("CanvasStore", () => {
    it("loads validated, hierarchical seed tasks without a network call", async () => {
        const store = new CanvasStore(new InMemorySeedAdapter([validTask]));
        await store.load();
        expect(store.tasks[0]).toMatchObject({ id: "1", duration: 9 });
        expect(store.tasks[0].parentId).toBeUndefined();
        expect(store.summary).toEqual({ completed: 0, inProgress: 1, onHold: 0, delayed: 0 });
    });

    it("reads com.seventwos.workspace.tasks room state", async () => {
        const getStateEvent = () => ({ tasks: [validTask] });
        const store = new CanvasStore(new MatrixRoomStateAdapter({ getStateEvent }));
        await store.load();
        expect(store.tasks).toHaveLength(1);
    });

    it("falls back to empty tasks for invalid task state", async () => {
        const store = new CanvasStore(new InMemorySeedAdapter([{ ...validTask, status: "Unknown" }]));
        await expect(store.load()).resolves.toBeUndefined();
        expect(store.tasks).toEqual([]);
    });

    it("falls back to empty tasks when the adapter throws", async () => {
        const store = new CanvasStore({
            load: () => {
                throw new Error("room unavailable");
            },
        });
        await expect(store.load()).resolves.toBeUndefined();
        expect(store.tasks).toEqual([]);
    });

    it.each(["hostile", 42, true, [validTask]])("treats non-object room state as empty: %j", async (state) => {
        const store = new CanvasStore(new MatrixRoomStateAdapter({ getStateEvent: () => state }));
        await store.load();
        expect(store.tasks).toEqual([]);
    });
});
