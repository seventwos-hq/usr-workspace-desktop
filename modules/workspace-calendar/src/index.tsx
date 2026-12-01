/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import type { Api, Module, ModuleFactory } from "@element-hq/element-web-module-api";
import { Calendar } from "./Calendar";
import style from "./style.css" with { type: "css" };
class WorkspaceCalendarModule implements Module {
    public static readonly moduleApiVersion = "^1.0.0 || ^2.0.0";
    public constructor(private readonly api: Api) {}
    public async load(): Promise<void> {
        const mount = document.querySelector<HTMLElement>("#workspace-calendar-mount, #seventwos-canvas-mount");
        if (!mount) return;
        if (!document.adoptedStyleSheets.includes(style)) document.adoptedStyleSheets.push(style);
        this.api.createRoot(mount).render(<Calendar />);
    }
}
export { Calendar } from "./Calendar";
export const calendarCanvasTab = {
    id: "calendar",
    label: "Calendar",
    tierGate: "small",
    icon: "calendar",
    component: Calendar,
};
export default WorkspaceCalendarModule satisfies ModuleFactory;
