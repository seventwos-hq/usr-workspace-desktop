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
    it("gates Canvas tabs by plan tier", () => {
        const registry = new CanvasTabRegistry();
        expect(registry.list("small").map(({ id }) => id)).toEqual(["plans", "overview", "kanban", "gantt", "files"]);
        registry.register({
            id: "calendar",
            source: "test",
            label: "Calendar",
            tierGate: "medium",
            icon: "calendar",
            component,
        });
        expect(registry.list("medium").map(({ id }) => id)).toContain("calendar");
        expect(registry.list("small").map(({ id }) => id)).not.toContain("calendar");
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

        expect(registry.list("large").filter(({ id }) => id === "calendar")).toHaveLength(1);
        expect(registry.list("medium")).toContainEqual(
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
            component,
        };
        registerCanvasTab(tab);
        expect(() => registerCanvasTab({ ...tab, id: "buffered", source: "test", label: "Buffered", icon: "buffered" })).not.toThrow();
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
            component: first,
        };

        registry.register(tab);
        expect(() => registry.register({ ...tab, component: second })).not.toThrow();
        expect(registry.list("medium")).toContainEqual(expect.objectContaining({ component: second }));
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
                component,
            }),
        ).toThrow("Canvas tab id already registered: kanban");
        expect(registry.list("small").filter(({ id }) => id === "kanban")).toHaveLength(1);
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
            component,
        });
        expect(planted).not.toHaveBeenCalled();
        expect(getCanvasTabRegistry().list("small")).toContainEqual(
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
