/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { GanttView, ganttBarPosition } from "./GanttView";
import type { Task } from "../store/TaskSchema";

const task: Task = {
    id: "1",
    name: "Discovery",
    assignee: "Alex",
    start: "2026-01-01",
    end: "2026-03-31",
    duration: 89,
    status: "In Progress",
    kanbanColumn: "In Progress",
    children: [],
};

describe("GanttView", () => {
    it("places date ranges on a January–December grid", () => {
        expect(ganttBarPosition("2026-01-01", "2026-03-31", 2026)).toEqual({ left: "0%", width: "25%" });
    });

    it("renders project metadata, sticky columns and annual quarters", () => {
        render(<GanttView tasks={[task]} projectName="Migration" projectManager="Alex" startDate="2026-01-01" />);
        expect(screen.getByText("PROJECT NAME")).toBeInTheDocument();
        expect(screen.getAllByText("Q1")).toHaveLength(1);
        expect(screen.getByText("Discovery")).toBeInTheDocument();
        expect(screen.getByTestId("gantt-bar-1")).toHaveAttribute("data-tone", "0");
    });
});
