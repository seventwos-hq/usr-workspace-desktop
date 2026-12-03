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
        expect(registry.list("small").map(({ id }) => id)).toEqual(["overview", "kanban", "gantt", "files"]);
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

    it("normalizes tabs and preserves unique normalized ids", () => {
        const registry = new CanvasTabRegistry();
        const notify = vi.spyOn(window, "dispatchEvent");
        registry.register({
            id: " calendar ",
            source: " test ",
            label: " Calendar ",
            tierGate: "medium",
            icon: " calendar ",
            component,
        });
        registry.register({
            id: "calendar",
            source: "other",
            label: "Other",
            tierGate: "large",
            icon: "other",
            component,
        });

        expect(registry.list("large").filter(({ id }) => id === "calendar")).toHaveLength(1);
        expect(registry.list("medium")).toContainEqual(
            expect.objectContaining({ id: "calendar", source: "test", label: "Calendar", icon: "calendar" }),
        );
        expect(notify).toHaveBeenCalledTimes(1);
    });

    it("buffers repeated normalized registrations only once", () => {
        registerCanvasTab({
            id: " calendar ",
            source: "test",
            label: " Calendar ",
            tierGate: "medium",
            icon: "calendar",
            component,
        });
        registerCanvasTab({
            id: "calendar",
            source: "test",
            label: "Other",
            tierGate: "large",
            icon: "other",
            component,
        });

        expect(getCanvasTabRegistry().list("large")).toContainEqual(
            expect.objectContaining({ id: "calendar", source: "test", label: "Calendar", icon: "calendar" }),
        );
    });

    it("does not throw on a default-id collision", () => {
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
        ).not.toThrow();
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
        { id: "calendar", source: "test", label: "Calendar", tierGate: "small", icon: "calendar", component: {} },
    ])("rejects malformed external tabs: %j", (tab) => {
        expect(() => registerCanvasTab(tab as never)).toThrow();
    });
});
