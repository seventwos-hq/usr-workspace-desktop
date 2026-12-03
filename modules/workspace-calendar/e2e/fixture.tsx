/* Copyright 2026 Element Creations Ltd. SPDX-License-Identifier: AGPL-3.0-only */
import { createRoot } from "react-dom/client";
import { CanvasShell } from "../../seventwos-canvas/src/components/CanvasShell";
import { CanvasTabRegistry } from "../../seventwos-canvas/src/registry/CanvasTabRegistry";
import { Calendar } from "../src/Calendar";
import "../../seventwos-canvas/src/style.css";
import "../src/style.css";

const tasks = [
    {
        id: "1",
        name: "Launch workspace",
        assignee: "Alex",
        start: "2026-01-01",
        end: "2026-03-31",
        duration: 89,
        status: "In Progress",
        kanbanColumn: "In Progress",
        children: [],
    },
    {
        id: "2",
        name: "Migrate contacts",
        assignee: "Sam",
        start: "2026-02-01",
        end: "2026-04-30",
        duration: 88,
        status: "On Hold",
        kanbanColumn: "Backlog",
        children: [],
    },
    {
        id: "3",
        name: "Ship calendar",
        assignee: "Morgan",
        start: "2026-01-15",
        end: "2026-02-28",
        duration: 44,
        status: "Completed",
        kanbanColumn: "Done",
        children: [],
    },
] as const;
const registry = new CanvasTabRegistry().register({
    id: "calendar",
    source: "workspace-calendar",
    label: "Calendar",
    tierGate: "small",
    icon: "calendar",
    component: Calendar,
});
document.documentElement.classList.add("seventwos-three-panel");
document.body.classList.toggle("dark", new URLSearchParams(location.search).has("dark"));
createRoot(document.querySelector("#root")!).render(
    <>
        <main className="fixture-shell" aria-label="Desktop shell">
            <section className="fixture-contacts" aria-label="Panel 1 contacts">
                <b>Contacts</b>
                <span>Alex Morgan</span>
                <span>Sam Taylor</span>
            </section>
            <section className="fixture-chat" aria-label="Panel 2 chat">
                <b># product</b>
                <article>
                    Alex
                    <br />
                    <small>Calendar is ready for review.</small>
                </article>
                <article>
                    Sam
                    <br />
                    <small>Kanban and Gantt look good.</small>
                </article>
            </section>
        </main>
        <section id="seventwos-canvas-mount" className="seventwos-panel-3">
            <CanvasShell tasks={tasks} registry={registry} />
        </section>
        <div id="portal-toast" role="status" style={{ position: "fixed", gridColumn: "auto" }}>
            Saved
        </div>
    </>,
);
