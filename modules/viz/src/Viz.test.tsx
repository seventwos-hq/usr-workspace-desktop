/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { render, screen } from "@testing-library/react";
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
    it("renders labels as text, never markup", () => {
        render(
            <Viz block={{ ...block("table"), columns: ["<b>Header</b>"], rows: [["<img src=x onerror=alert(1)>"]] }} />,
        );
        expect(document.querySelector("img,b")).toBeNull();
        expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
    });
});
