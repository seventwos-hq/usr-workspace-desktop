/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import type { Module, Api, ModuleFactory } from "@element-hq/element-web-module-api";
import { CanvasShell } from "./components/CanvasShell";
import { InMemorySeedAdapter, CanvasStore } from "./store/CanvasStore";
import style from "./style.css" with { type: "css" };
class SeventwosCanvasModule implements Module {
    public static readonly moduleApiVersion = "^1.0.0 || ^2.0.0";
    public constructor(private readonly api: Api) {}
    public async load(): Promise<void> {
        let mount = document.querySelector<HTMLElement>("#seventwos-canvas-mount");
        if (!mount) {
            mount = document.createElement("div");
            mount.id = "seventwos-canvas-mount";
            this.api.rootNode.before(mount);
        }
        if (typeof CSSStyleSheet !== "undefined" && style instanceof CSSStyleSheet) {
            if (!document.adoptedStyleSheets.includes(style)) document.adoptedStyleSheets.push(style);
        }
        const store = new CanvasStore(new InMemorySeedAdapter());
        await store.load();
        this.api.createRoot(mount).render(<CanvasShell api={this.api} tasks={store.tasks} />);
    }
}
export default SeventwosCanvasModule satisfies ModuleFactory;
