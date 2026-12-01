/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { KanbanView } from "./KanbanView";
import type { Task } from "../store/TaskSchema";

const task: Task = {
    id: "42",
    name: "Prepare plan",
    assignee: "Alex",
    start: "2026-01-01",
    end: "2026-01-05",
    duration: 4,
    status: "In Progress",
    kanbanColumn: "In Progress",
    children: [],
};

describe("KanbanView", () => {
    it("inserts a management services task reference through the composer", () => {
        const insert = vi.fn();
        render(<KanbanView tasks={[task]} api={{ composer: { insertPlaintextIntoComposer: insert } }} />);
        fireEvent.click(screen.getByRole("button", { name: /prepare plan/i }));
        expect(insert).toHaveBeenCalledWith("@management-services Task 42: Prepare plan", { view: "room" });
    });

    it("uses an insertion callback when no composer API is mounted", () => {
        const insert = vi.fn();
        render(<KanbanView tasks={[task]} onInsertTask={insert} />);
        fireEvent.click(screen.getByRole("button", { name: /prepare plan/i }));
        expect(insert).toHaveBeenCalledWith("@management-services Task 42: Prepare plan");
    });
});
