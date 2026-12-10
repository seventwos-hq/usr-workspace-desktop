/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { task } from "../store/CanvasStore";
import type { PlansMutation } from "../store/PlansSequencerAdapter";
import { KanbanView } from "./KanbanView";
import { GanttView } from "./GanttView";
import { PlansView } from "./PlansView";

const item = task({
    id: "1",
    name: "Launch",
    assignee: "Alex",
    start: "2026-01-01",
    end: "2026-01-03",
    status: "In Progress",
    kanbanColumn: "In Progress",
});

describe("persisted plan views", () => {
    it("moves a Kanban task only after sequencer confirmation", async () => {
        let confirm!: () => void;
        const mutate = vi.fn(
            () =>
                new Promise<void>((resolve) => {
                    confirm = resolve;
                }),
        );
        const view = render(<KanbanView tasks={[item]} onMutate={mutate} />);
        fireEvent.change(screen.getByLabelText("Move Launch"), { target: { value: "Done" } });
        expect(screen.getByText("In Progress", { selector: "option" })).toBeInTheDocument();
        expect(mutate).toHaveBeenCalledWith({
            kind: "task.column.set",
            taskId: "1",
            kanbanColumn: "Done",
        } satisfies PlansMutation);
        view.rerender(<KanbanView tasks={[item]} onMutate={mutate} />);
        expect(screen.getByLabelText("Move Launch")).toHaveValue("In Progress");
        confirm();
    });

    it("sends Plans create and activate lifecycle mutations", async () => {
        const mutate = vi.fn().mockResolvedValue(undefined);
        render(<PlansView plans={[{ id: "p", name: "Migration", status: "proposed" }]} onMutate={mutate} />);
        fireEvent.change(screen.getByLabelText("New plan name"), { target: { value: "Next" } });
        fireEvent.click(screen.getByRole("button", { name: "Create plan" }));
        expect(mutate).toHaveBeenCalledWith({ kind: "plan.create", planId: expect.any(String), name: "Next" });
        await waitFor(() => expect(screen.getByRole("button", { name: "Activate Migration" })).not.toBeDisabled());
        fireEvent.click(screen.getByRole("button", { name: "Activate Migration" }));
        expect(mutate).toHaveBeenCalledWith({ kind: "plan.status.set", planId: "p", status: "active" });
    });

    it("shows an error and keeps Gantt dates unchanged when persistence fails", async () => {
        const mutate = vi.fn().mockRejectedValue(new Error("The plan changed in another session."));
        render(<GanttView tasks={[item]} onMutate={mutate} />);
        fireEvent.change(screen.getByLabelText("End date for Launch"), { target: { value: "2026-01-05" } });
        fireEvent.click(screen.getByRole("button", { name: "Save Launch dates" }));
        expect(await screen.findByRole("alert")).toHaveTextContent("The plan changed in another session.");
        expect(screen.getByLabelText("End date for Launch")).toHaveValue("2026-01-03");
    });
});
