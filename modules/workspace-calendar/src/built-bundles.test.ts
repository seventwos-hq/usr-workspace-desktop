/* Copyright 2026 Element Creations Ltd. SPDX-License-Identifier: AGPL-3.0-only */

// @vitest-environment node
import { readFileSync } from "node:fs";
import { build } from "vite";
import { describe, expect, it } from "vitest";

class TestStyleSheet {
    public replaceSync(): void {}
}

describe("built module bundles", () => {
    it("imports one shared private registry module", async () => {
        await build({
            root: new URL("../../seventwos-canvas", import.meta.url).pathname,
            configFile: new URL("../../../modules/seventwos-canvas/vite.config.ts", import.meta.url).pathname,
        });
        await build({
            root: new URL("..", import.meta.url).pathname,
            configFile: new URL("../../../modules/workspace-calendar/vite.config.ts", import.meta.url).pathname,
        });
        const calendar = readFileSync(new URL("../lib/index.js", import.meta.url), "utf8");
        expect(calendar).toContain('from "../seventwos-canvas/lib/registry.js"');
        expect(calendar).not.toMatch(/@seventwos|canvasRegistryChannel|2c5f5bdc/);
    }, 30_000);

    it("shares registrations across separately built modules", async () => {
        Object.assign(globalThis, {
            CSSStyleSheet: TestStyleSheet,
            CustomEvent: class {},
            document: { adoptedStyleSheets: [] },
            window: globalThis,
            dispatchEvent: () => true,
        });
        const calendarBundle = await import(new URL("../lib/index.js?shared", import.meta.url).href);
        const CalendarModule = calendarBundle.default;
        await new CalendarModule({}).load();
        const canvas = await import(new URL("../../seventwos-canvas/lib/registry.js", import.meta.url).href);
        expect(canvas.getCanvasTabRegistry().list("small")).toContainEqual(
            expect.objectContaining({ id: "calendar", source: "workspace-calendar" }),
        );
    }, 30_000);

    it("never consults or mutates a planted global registry slot", async () => {
        const key = Symbol.for("seventwos.canvasRegistryChannel.v4");
        const planted = {
            register: () => {
                throw new Error("planted slot consulted");
            },
        };
        Object.defineProperty(globalThis, key, { configurable: true, value: planted });
        Object.assign(globalThis, {
            CSSStyleSheet: TestStyleSheet,
            CustomEvent: class {},
            document: { adoptedStyleSheets: [] },
            window: globalThis,
            dispatchEvent: () => true,
        });
        const calendarBundle = await import(new URL("../lib/index.js?planted", import.meta.url).href);
        const CalendarModule = calendarBundle.default;
        await expect(new CalendarModule({}).load()).resolves.toBeUndefined();
        expect(Object.getOwnPropertyDescriptor(globalThis, key)?.value).toBe(planted);
        const canvas = await import(new URL("../../seventwos-canvas/lib/registry.js?planted", import.meta.url).href);
        expect(canvas.getCanvasTabRegistry().list("small")).toContainEqual(
            expect.objectContaining({ id: "calendar", source: "workspace-calendar" }),
        );
        delete (globalThis as Record<symbol, unknown>)[key];
    }, 30_000);
});
