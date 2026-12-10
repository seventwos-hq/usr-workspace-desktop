/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { createRoot } from "react-dom/client";
import { CanvasShell } from "../src/components/CanvasShell";
import type { Task } from "../src/store/TaskSchema";
import "../src/style.css";

const dark = new URLSearchParams(location.search).get("theme") === "dark";
const tokens = {
    "--cpd-color-text-primary": dark ? "#fafafa" : "#181818",
    "--cpd-color-text-secondary": dark ? "#a1a1a1" : "#525252",
    "--cpd-color-text-disabled": dark ? "#717171" : "#717171",
    "--cpd-color-text-action-primary": dark ? "#fafafa" : "#181818",
    "--cpd-color-text-on-solid-primary": dark ? "#090909" : "#ffffff",
    "--cpd-color-bg-canvas-default": dark ? "#090909" : "#ffffff",
    "--cpd-color-bg-subtle-primary": dark ? "#272727" : "#f4f4f4",
    "--cpd-color-bg-subtle-secondary": dark ? "#181818" : "#f4f4f4",
    "--cpd-color-bg-action-primary-rest": dark ? "#fafafa" : "#272727",
    "--cpd-color-border-disabled": dark ? "#3f3f3f" : "#d4d4d4",
    "--cpd-color-border-interactive-secondary": dark ? "#a1a1a1" : "#717171",
    "--cpd-space-1x": "4px",
    "--cpd-space-2x": "8px",
    "--cpd-space-3x": "12px",
    "--cpd-space-4x": "16px",
    "--cpd-space-5x": "20px",
    "--cpd-space-6x": "24px",
    "--cpd-space-8x": "32px",
    "--cpd-space-12x": "48px",
    "--cpd-radius-pill-effect": "12px",
};
for (const [name, value] of Object.entries(tokens)) document.documentElement.style.setProperty(name, value);
document.documentElement.style.colorScheme = dark ? "dark" : "light";
document.body.style.margin = "0";

const tasks: Task[] = [
    {
        id: "184",
        name: "Polish desktop navigation",
        assignee: "Alex",
        start: "2026-12-07",
        end: "2026-12-10",
        duration: 3,
        status: "In Progress",
        kanbanColumn: "In Progress",
        children: [],
    },
    {
        id: "192",
        name: "Review release checklist",
        assignee: "Morgan",
        start: "2026-12-09",
        end: "2026-12-12",
        duration: 3,
        status: "On Hold",
        kanbanColumn: "Review",
        children: [],
    },
    {
        id: "201",
        name: "Publish workspace guide",
        assignee: "Sam",
        start: "2026-12-11",
        end: "2026-12-15",
        duration: 4,
        status: "Delayed",
        kanbanColumn: "Approved",
        children: [],
    },
    {
        id: "167",
        name: "Validate responsive layout",
        assignee: "Riley",
        start: "2026-12-01",
        end: "2026-12-04",
        duration: 3,
        status: "Completed",
        kanbanColumn: "Done",
        children: [],
    },
];
localStorage.setItem("seventwos.canvas.activeTab", "kanban");
createRoot(document.querySelector("#root")!).render(
    <CanvasShell
        getAccessToken={() => "proof-token"}
        tasks={tasks}
        plans={[{ id: "release", name: "December workspace release", status: "active" }]}
        tier="medium"
        capabilities={["panel3.overview", "panel3.kanban", "panel3.gantt", "panel3.plans"]}
        privacyLabel="Private workspace"
    />,
);
