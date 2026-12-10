/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { beforeEach, describe, expect, it, vi } from "vitest";
import WorkspaceCalendarModule from "./index";
import { getCanvasTabRegistry } from "@seventwos/seventwos-canvas/registry";

vi.mock("./style.css", () => ({ default: {} }));
vi.mock("./Calendar", () => ({ Calendar: () => null }));

describe("WorkspaceCalendarModule", () => {
    beforeEach(() => {
        document.body.replaceChildren();
    });

    it("registers Calendar with the Panel 3 Canvas registry", async () => {
        const registry = getCanvasTabRegistry();
        const api = { rootNode: document.createElement("div"), createRoot: vi.fn() };

        await new WorkspaceCalendarModule(api as never).load();

        expect(registry.list("medium")).toContainEqual(
            expect.objectContaining({ id: "calendar", source: "workspace-calendar", label: "Calendar" }),
        );
        expect(api.createRoot).not.toHaveBeenCalled();
    });

    it("buffers Calendar registration while Canvas is absent", async () => {
        const api = { rootNode: document.createElement("div"), createRoot: vi.fn() };

        await new WorkspaceCalendarModule(api as never).load();

        expect(getCanvasTabRegistry().list("medium")).toContainEqual(
            expect.objectContaining({ id: "calendar", source: "workspace-calendar", label: "Calendar" }),
        );
        expect(api.createRoot).not.toHaveBeenCalled();
    });

    it("does not overwrite a Canvas mount while Canvas is absent", async () => {
        const mount = document.createElement("div");
        mount.id = "seventwos-canvas-mount";
        document.body.append(mount);
        const api = { rootNode: document.createElement("div"), createRoot: vi.fn() };

        await new WorkspaceCalendarModule(api as never).load();

        expect(api.createRoot).not.toHaveBeenCalled();
    });
});
