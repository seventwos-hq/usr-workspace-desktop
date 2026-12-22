/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import type { ComponentType } from "react";
import type { Api } from "@element-hq/element-web-module-api";
import type { Task } from "../store/TaskSchema";
import { OverviewView } from "../components/OverviewView";
import { PlansView } from "../components/PlansView";
import { KanbanView } from "../components/KanbanView";
import { GanttView } from "../components/GanttView";
import type { Plan, PlansMutation } from "../store/PlansSequencerAdapter";
import { FilesMemoryView } from "../components/FilesMemoryView";
import { ModelingView } from "../components/ModelingView";
export type CanvasTier = "small" | "medium" | "large" | "enterprise";
export interface CanvasViewProps {
    tasks?: Task[];
    plans?: Plan[];
    onMutate?: (mutation: PlansMutation) => Promise<void>;
    api?: Api;
    tier?: CanvasTier;
    getAccessToken?: () => string | undefined | Promise<string | undefined>;
}
export interface CanvasTab {
    id: string;
    label: string;
    tierGate: CanvasTier;
    icon: string;
    source: string;
    capability: string;
    component: ComponentType<CanvasViewProps>;
}
const rank: Record<CanvasTier, number> = { small: 0, medium: 1, large: 2, enterprise: 3 };
let localRegistry: CanvasTabRegistry | undefined;
const localPending = new Map<string, CanvasTab>();

function normalizeCanvasTab(tab: unknown): CanvasTab {
    if (!tab || typeof tab !== "object") throw new Error("Canvas tab is required");
    const candidate = tab as Partial<CanvasTab>;
    if (typeof candidate.id !== "string" || !candidate.id.trim()) throw new Error("Canvas tab id is required");
    if (typeof candidate.label !== "string" || !candidate.label.trim()) throw new Error("Canvas tab label is required");
    if (typeof candidate.source !== "string" || !candidate.source.trim())
        throw new Error("Canvas tab source is required");
    if (
        candidate.tierGate !== "small" &&
        candidate.tierGate !== "medium" &&
        candidate.tierGate !== "large" &&
        candidate.tierGate !== "enterprise"
    )
        throw new Error("Invalid canvas tier");
    if (typeof candidate.icon !== "string" || !candidate.icon.trim()) throw new Error("Canvas tab icon is required");
    if (typeof candidate.component !== "function") throw new Error("Canvas tab component is required");
    if (typeof candidate.capability !== "string" || !candidate.capability.trim()) {
        throw new Error("Canvas tab capability is required");
    }
    return {
        id: candidate.id.trim(),
        label: candidate.label.trim(),
        source: candidate.source.trim(),
        tierGate: candidate.tierGate,
        icon: candidate.icon.trim(),
        capability: candidate.capability.trim(),
        component: candidate.component,
    };
}

function isSameCanvasTab(left: CanvasTab, right: CanvasTab): boolean {
    return (
        left.id === right.id &&
        left.label === right.label &&
        left.source === right.source &&
        left.tierGate === right.tierGate &&
        left.icon === right.icon &&
        left.capability === right.capability
    );
}

function assertNoConflict(existing: CanvasTab | undefined, tab: CanvasTab): boolean {
    if (!existing) return false;
    if (isSameCanvasTab(existing, tab)) return existing.component === tab.component;
    throw new Error(`Canvas tab id already registered: ${tab.id}`);
}

export function registerCanvasTab(tab: CanvasTab): void {
    const normalized = normalizeCanvasTab(tab);
    if (localRegistry) {
        localRegistry.register(normalized);
        return;
    }
    if (assertNoConflict(localPending.get(normalized.id), normalized)) return;
    localPending.set(normalized.id, normalized);
}

export function getCanvasTabRegistry(): CanvasTabRegistry {
    if (localRegistry) return localRegistry;
    localRegistry = new CanvasTabRegistry();
    for (const tab of localPending.values()) localRegistry.register(tab, false);
    localPending.clear();
    return localRegistry;
}

export class CanvasTabRegistry {
    private readonly tabs = new Map<string, CanvasTab>();
    public constructor(
        defaults: CanvasTab[] = [
            {
                id: "plans",
                source: "builtin",
                label: "Plans",
                tierGate: "small",
                icon: "plans",
                capability: "panel3.plans",
                component: PlansView,
            },
            {
                id: "overview",
                source: "builtin",
                label: "Overview",
                tierGate: "small",
                icon: "overview",
                capability: "panel3.overview",
                component: OverviewView,
            },
            {
                id: "kanban",
                source: "builtin",
                label: "Kanban",
                tierGate: "small",
                icon: "board",
                capability: "panel3.kanban",
                component: KanbanView,
            },
            {
                id: "gantt",
                source: "builtin",
                label: "Gantt",
                tierGate: "small",
                icon: "timeline",
                capability: "panel3.gantt",
                component: GanttView,
            },
            {
                id: "files",
                source: "builtin",
                label: "Files & Memory",
                tierGate: "small",
                icon: "files",
                capability: "panel3.files_memory",
                component: FilesMemoryView,
            },
            {
                id: "modeling",
                source: "builtin",
                label: "Modeling",
                tierGate: "small",
                icon: "modeling",
                capability: "panel3.modeling",
                component: ModelingView,
            },
        ],
    ) {
        defaults.forEach((tab) => this.register(tab, false));
    }
    public has(id: string): boolean {
        return this.tabs.has(id);
    }
    public register(tab: CanvasTab, notify = true): this {
        const normalized = normalizeCanvasTab(tab);
        if (assertNoConflict(this.tabs.get(normalized.id), normalized)) return this;
        this.tabs.set(normalized.id, normalized);
        if (notify) window.dispatchEvent(new CustomEvent("seventwos:canvas-tab-registered"));
        return this;
    }
    /** List tabs for a tier, optionally restricted to the supplied capabilities. */
    public list(tier: CanvasTier, capabilities?: string[]): CanvasTab[] {
        return [...this.tabs.values()]
            .filter((tab) => tab.id !== "calendar" || tier !== "small")
            .filter((tab) => rank[tab.tierGate] <= rank[tier])
            .filter((tab) => !capabilities || capabilities.includes(tab.capability));
    }
}
