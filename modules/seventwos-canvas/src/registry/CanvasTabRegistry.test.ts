/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it } from "vitest";
import { CanvasTabRegistry } from "./CanvasTabRegistry";

const component = () => null;

describe("CanvasTabRegistry", () => {
    it("registers the Small tabs and supports gated extensions", () => {
        const registry = new CanvasTabRegistry();
        expect(registry.list("small").map(({ id }) => id)).toEqual(["overview", "kanban", "gantt", "files"]);
        registry.register({ id: "calendar", label: "Calendar", tierGate: "medium", icon: "calendar", component });
        expect(registry.list("medium").map(({ id }) => id)).toContain("calendar");
        expect(registry.list("small").map(({ id }) => id)).not.toContain("calendar");
    });
});
