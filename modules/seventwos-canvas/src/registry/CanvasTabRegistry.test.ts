/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { CanvasTabRegistry, getCanvasTabRegistry, registerCanvasTab } from "./CanvasTabRegistry";

const component = (): ReactNode => null;

describe("CanvasTabRegistry", () => {
    it("requires an explicit valid capability with no id-derived fallback", () => {
        const registry = new CanvasTabRegistry([]);
        const tab = {
            id: "files",
            source: "test",
            label: "Files",
            tierGate: "small" as const,
            icon: "files",
            component,
        };
        expect(() => registry.register(tab as never)).toThrow("Canvas tab capability is required");
        expect(() => registry.register({ ...tab, capability: 42 } as never)).toThrow(
            "Canvas tab capability is required",
        );
        registry.register({ ...tab, capability: "panel3.files_memory" });
        expect(registry.list("small", ["panel3.files"])).toHaveLength(0);
        expect(registry.list("small", ["panel3.files_memory"])).toHaveLength(1);
    });
    it("gates Canvas tabs by plan tier", () => {
        const registry = new CanvasTabRegistry();
        const capabilities = [
            "panel3.plans",
            "panel3.overview",
            "panel3.kanban",
            "panel3.gantt",
            "panel3.files_memory",
            "panel3.modeling",
            "panel3.test",
        ];
        expect(registry.list("small", capabilities).map(({ id }) => id)).toEqual([
            "plans",
            "overview",
            "kanban",
            "gantt",
            "files",
            "modeling",
        ]);
        registry.register({
            id: "calendar",
            source: "test",
            label: "Calendar",
            tierGate: "medium",
            icon: "calendar",
            capability: "panel3.test",
            component,
        });
        expect(registry.list("medium", capabilities).map(({ id }) => id)).toContain("calendar");
        expect(registry.list("small", capabilities).map(({ id }) => id)).not.toContain("calendar");
    });

    it("filters by explicit capabilities and permits all tabs when they are omitted", () => {
        const registry = new CanvasTabRegistry([]);
        registry.register({
            id: "reports",
            source: "test",
            label: "Reports",
            tierGate: "small",
            icon: "reports",
            capability: "panel3.custom_reports",
            component,
        });
        expect(registry.list("small", ["panel3.custom_reports"])).toHaveLength(1);
        expect(registry.list("small", ["panel3.reports"])).toHaveLength(0);
        expect(registry.list("small", [])).toHaveLength(0);
        expect(registry.list("small", undefined)).toHaveLength(1);
    });

    it("normalizes tabs and makes identical registrations idempotent", () => {
        const registry = new CanvasTabRegistry();
        const notify = vi.spyOn(window, "dispatchEvent");
        const tab = {
            id: " calendar ",
            source: " test ",
            label: " Calendar ",
            tierGate: "medium" as const,
            icon: " calendar ",
            capability: "panel3.test",
            component,
        };
        registry.register(tab);
        registry.register({ ...tab, id: "calendar", source: "test", label: "Calendar", icon: "calendar" });
        expect(() =>
            registry.register({
                id: "calendar",
                source: "other",
                label: "Other",
                tierGate: "large",
                icon: "other",
                capability: "panel3.test",
                component,
            }),
        ).toThrow("Canvas tab id already registered: calendar");
        expect(() =>
            registry.register({
                ...tab,
                id: "calendar",
                source: "test",
                label: "Calendar",
                icon: "calendar",
                component: (): ReactNode => "different",
            }),
        ).not.toThrow();

        expect(registry.list("large", ["panel3.test"]).filter(({ id }) => id === "calendar")).toHaveLength(1);
        expect(registry.list("medium", ["panel3.test"])).toContainEqual(
            expect.objectContaining({ id: "calendar", source: "test", label: "Calendar", icon: "calendar" }),
        );
        expect(notify).toHaveBeenCalledTimes(2);
    });

    it("rejects a conflicting duplicate registration while allowing an identical buffered registration", () => {
        const tab = {
            id: " buffered ",
            source: " test ",
            label: " Buffered ",
            tierGate: "medium" as const,
            icon: " buffered ",
            capability: "panel3.test",
            component,
        };
        registerCanvasTab(tab);
        expect(() =>
            registerCanvasTab({ ...tab, id: "buffered", source: "test", label: "Buffered", icon: "buffered" }),
        ).not.toThrow();
        expect(() => registerCanvasTab({ ...tab, id: "buffered", tierGate: "large" })).toThrow(
            "Canvas tab id already registered: buffered",
        );
    });

    it("allows a same-source bundle to re-register with a new component identity", () => {
        const registry = new CanvasTabRegistry();
        const first = (): ReactNode => null;
        const second = (): ReactNode => null;
        const tab = {
            id: "same-source",
            source: "test",
            label: "Same source",
            tierGate: "medium" as const,
            icon: "calendar",
            capability: "panel3.test",
            component: first,
        };

        registry.register(tab);
        expect(() => registry.register({ ...tab, component: second })).not.toThrow();
        expect(registry.list("medium", ["panel3.test"])).toContainEqual(expect.objectContaining({ component: second }));
        expect(() => registry.register({ ...tab, component: second, label: "Conflicting label" })).toThrow(
            "Canvas tab id already registered: same-source",
        );
    });

    it("rejects a default-id collision", () => {
        const registry = getCanvasTabRegistry();
        expect(() =>
            registerCanvasTab({
                id: " kanban ",
                source: "test",
                label: "Foreign Kanban",
                tierGate: "small",
                icon: "foreign",
                capability: "panel3.test",
                component,
            }),
        ).toThrow("Canvas tab id already registered: kanban");
        expect(registry.list("small", ["panel3.kanban"]).filter(({ id }) => id === "kanban")).toHaveLength(1);
    });

    it("returns one module-private registry", () => {
        expect(getCanvasTabRegistry()).toBe(getCanvasTabRegistry());
    });
    it("ignores registry-shaped global slots", () => {
        const planted = vi.fn();
        const key = Symbol.for("seventwos.canvasRegistryChannel.v4");
        Object.defineProperty(globalThis, key, {
            configurable: true,
            value: Object.freeze({ register: planted }),
        });
        registerCanvasTab({
            id: "private-registry",
            source: "test",
            label: "Private registry",
            tierGate: "small",
            icon: "calendar",
            capability: "panel3.test",
            component,
        });
        expect(planted).not.toHaveBeenCalled();
        expect(getCanvasTabRegistry().list("small", ["panel3.test"])).toContainEqual(
            expect.objectContaining({ id: "private-registry", source: "test" }),
        );
        delete (globalThis as Record<symbol, unknown>)[key];
    });

    it.each([
        { id: " ", source: "test", label: "Calendar", tierGate: "small", icon: "calendar", component },
        { id: "calendar", source: "test", label: " ", tierGate: "small", icon: "calendar", component },
        { id: "calendar", source: " ", label: "Calendar", tierGate: "small", icon: "calendar", component },
        { id: "invalid-tier", source: "test", label: "Calendar", tierGate: "invalid", icon: "calendar", component },
        { id: "calendar", source: "test", label: "Calendar", tierGate: "small", icon: " ", component },
        { id: "calendar", source: "test", label: "Calendar", tierGate: "small", icon: "calendar", component: {} },
    ])("rejects malformed external tabs: %j", (tab) => {
        expect(() => registerCanvasTab(tab as never)).toThrow();
    });
});
