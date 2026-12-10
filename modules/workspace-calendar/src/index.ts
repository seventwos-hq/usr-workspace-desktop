/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import type { Api, Module, ModuleFactory } from "@element-hq/element-web-module-api";
import { Calendar } from "./Calendar";
import style from "./style.css" with { type: "css" };
import { registerCanvasTab, type CanvasTab } from "@seventwos/seventwos-canvas/registry";
export const calendarCanvasTab: CanvasTab = {
    id: "calendar",
    source: "workspace-calendar",
    label: "Calendar",
    tierGate: "small",
    icon: "calendar",
    capability: "panel3.calendar",
    component: Calendar,
};
class WorkspaceCalendarModule implements Module {
    public static readonly moduleApiVersion = "^1.0.0 || ^2.0.0";
    public constructor(private readonly api: Api) {}
    public async load(): Promise<void> {
        if (typeof CSSStyleSheet !== "undefined" && style instanceof CSSStyleSheet) {
            if (!document.adoptedStyleSheets.includes(style)) document.adoptedStyleSheets.push(style);
        }
        registerCanvasTab(calendarCanvasTab);
    }
}
export { Calendar } from "./Calendar";
export default WorkspaceCalendarModule satisfies ModuleFactory;
