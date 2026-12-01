/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Viz } from "./Viz";
import { KINDS, type VizKind, VIZ_TYPE } from "./schema";
const block = (kind: VizKind) => ({
    type: VIZ_TYPE as typeof VIZ_TYPE,
    version: 1 as const,
    kind,
    title: "Quarterly result",
    columns: ["Region", "Actual", "Target"],
    rows: [
        ["North", 3, 2],
        ["South", 7, 5],
    ],
});
describe("Viz", () => {
    it.each(KINDS)("renders %s", (kind) => {
        const { container } = render(<Viz block={block(kind)} />);
        expect(container.querySelector(".seventwos-viz")).toBeInTheDocument();
        expect(screen.getByRole("heading", { name: "Quarterly result" })).toBeInTheDocument();
    });
    it("toggles to a semantic table", async () => {
        const user = userEvent.setup();
        render(<Viz block={block("line")} />);
        expect(screen.queryByRole("table")).not.toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "Show as table" }));
        expect(screen.getByRole("table")).toBeInTheDocument();
        expect(screen.getByRole("columnheader", { name: "Region" })).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "Show chart" }));
        expect(screen.queryByRole("table")).not.toBeInTheDocument();
    });
    it("moves keyboard focus between chart values", async () => {
        const user = userEvent.setup();
        render(<Viz block={block("line")} />);
        const chart = screen.getByRole("group", { name: "Quarterly result chart" }),
            values = within(chart).getAllByRole("img");
        expect(values).toHaveLength(4);
        values[0].focus();
        await user.keyboard("{ArrowRight}");
        expect(values[1]).toHaveFocus();
        await user.keyboard("{End}");
        expect(values[3]).toHaveFocus();
        await user.keyboard("{Home}");
        expect(values[0]).toHaveFocus();
    });
    it.each(["heatmap", "pie", "scatter"] as const)("moves keyboard focus between %s values", async (kind) => {
        const user = userEvent.setup();
        render(<Viz block={block(kind)} />);
        const chart = screen.getByRole("group", { name: "Quarterly result chart" }),
            values = within(chart).getAllByRole("img");
        values[0].focus();
        await user.keyboard("{ArrowRight}");
        expect(values[1]).toHaveFocus();
        await user.keyboard("{End}");
        expect(values.at(-1)).toHaveFocus();
        await user.keyboard("{Home}");
        expect(values[0]).toHaveFocus();
    });
    it("uses fixed accessible foreground and background pairs for heatmap bands", () => {
        render(<Viz block={{ ...block("heatmap"), columns: ["A", "B", "C"], rows: [[1, 5, 10]] }} />);
        const cells = within(screen.getByRole("group", { name: "Quarterly result chart" })).getAllByRole("img");
        expect(cells.map((cell) => [cell.style.background, cell.style.color])).toEqual([
            ["#e8edf3", "#171717"],
            ["#a9c7e8", "#171717"],
            ["#2457a6", "#ffffff"],
        ]);
    });
    it("announces the heatmap title once while retaining per-cell labels", () => {
        render(<Viz block={block("heatmap")} />);
        expect(screen.getAllByText("Quarterly result chart")).toHaveLength(1);
        expect(screen.getByRole("group", { name: "Quarterly result chart" })).toBeInTheDocument();
    });
    it("labels the semantic table and connects the view toggle to it", async () => {
        const user = userEvent.setup();
        render(<Viz block={block("bar")} />);
        const toggle = screen.getByRole("button", { name: "Show as table" });
        await user.click(toggle);
        const table = screen.getByRole("table", { name: "Quarterly result data" });
        expect(toggle).toHaveAttribute("aria-controls", table.id);
        expect(toggle).toHaveAttribute("aria-pressed", "true");
    });
    it("renders an announced empty state", () => {
        render(<Viz block={{ ...block("bar"), rows: [] }} />);
        expect(screen.getByRole("status")).toHaveTextContent("No data to display");
        expect(screen.queryByRole("group", { name: /chart/u })).not.toBeInTheDocument();
    });
    it.each([
        ["loading", "Loading visualization", "status"],
        ["error", "Visualization unavailable", "alert"],
    ] as const)("renders the %s state", (state, message, role) => {
        render(<Viz state={state} />);
        expect(screen.getByRole(role)).toHaveTextContent(message);
    });
    it("renders a custom error message", () => {
        render(<Viz state="error" errorMessage="Unable to load this chart." />);
        expect(screen.getByRole("alert")).toHaveTextContent("Unable to load this chart.");
    });
    it("renders labels as text, never markup", () => {
        render(
            <Viz block={{ ...block("table"), columns: ["<b>Header</b>"], rows: [["<img src=x onerror=alert(1)>"]] }} />,
        );
        expect(document.querySelector("img,b")).toBeNull();
        expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
    });
});
