/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import type { ComponentType } from "react";
import { OverviewView } from "../components/OverviewView";
import { KanbanView } from "../components/KanbanView";
import { GanttView } from "../components/GanttView";
import { FilesMemoryView } from "../components/FilesMemoryView";
export type CanvasTier = "small" | "medium" | "large";
export interface CanvasTab {
    id: string;
    label: string;
    tierGate: CanvasTier;
    icon: string;
    component: ComponentType<any>;
}
const rank: Record<CanvasTier, number> = { small: 0, medium: 1, large: 2 };
export class CanvasTabRegistry {
    private readonly tabs = new Map<string, CanvasTab>();
    public constructor() {
        [
            {
                id: "overview",
                label: "Overview",
                tierGate: "small" as const,
                icon: "overview",
                component: OverviewView,
            },
            { id: "kanban", label: "Kanban", tierGate: "small" as const, icon: "board", component: KanbanView },
            { id: "gantt", label: "Gantt", tierGate: "small" as const, icon: "timeline", component: GanttView },
            {
                id: "files",
                label: "Files & Memory",
                tierGate: "small" as const,
                icon: "files",
                component: FilesMemoryView,
            },
        ].forEach((t) => this.register(t));
    }
    public register(tab: CanvasTab): this {
        this.tabs.set(tab.id, tab);
        return this;
    }
    public list(tier: CanvasTier): CanvasTab[] {
        return [...this.tabs.values()].filter((tab) => rank[tab.tierGate] <= rank[tier]);
    }
}
