/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import type { Root } from "react-dom/client";
import type { Module, Api, ModuleFactory } from "@element-hq/element-web-module-api";
import { CanvasShell } from "./components/CanvasShell";
import { getCanvasTabRegistry } from "./registry/CanvasTabRegistry";
import { InMemorySeedAdapter, CanvasStore } from "./store/CanvasStore";
import style from "./style.css" with { type: "css" };

const ownerKey = Symbol.for("seventwos.canvasOwner");
type CanvasOwner = { root: Root; dispose(): void };
type OwnedCanvasMount = HTMLElement & { [ownerKey]?: unknown };
type AccessTokenApi = Api & {
    getAccessToken?: () => string | undefined | Promise<string | undefined>;
};

function getAccessTokenFromModuleApi(api: AccessTokenApi): () => string | undefined | Promise<string | undefined> {
    if (typeof api.getAccessToken !== "function") {
        return () => {
            throw new Error("The module API does not provide current-session authentication for Files & Memory.");
        };
    }
    const getAccessToken = api.getAccessToken.bind(api);
    return () => getAccessToken();
}

function isCanvasOwner(value: unknown): value is CanvasOwner {
    if (!value || typeof value !== "object") return false;
    const candidate = value as Partial<CanvasOwner>;
    return typeof candidate.dispose === "function" && !!candidate.root && typeof candidate.root === "object";
}

class SeventwosCanvasModule implements Module {
    public static readonly moduleApiVersion = "^1.0.0 || ^2.0.0";
    public constructor(private readonly api: Api) {}
    public async load(): Promise<void> {
        let mount = document.querySelector<OwnedCanvasMount>("#seventwos-canvas-mount");
        if (!mount) {
            mount = document.createElement("section");
            mount.id = "seventwos-canvas-mount";
            mount.setAttribute("aria-label", "Panel 3 workspace");
            mount.className = "seventwos-panel-3";
            this.api.rootNode.before(mount);
        }
        mount.classList.add("seventwos-panel-3");
        mount.classList.remove("seventwos-panel-3--dismissed");
        document.documentElement.classList.add("seventwos-three-panel");
        if (typeof CSSStyleSheet !== "undefined" && style instanceof CSSStyleSheet) {
            if (!document.adoptedStyleSheets.includes(style)) document.adoptedStyleSheets.push(style);
        }
        const previousOwner = mount[ownerKey];
        if (isCanvasOwner(previousOwner)) {
            try {
                previousOwner.dispose();
            } catch {
                // A stale owner may already have been torn down by another bundle.
            }
        }
        delete mount[ownerKey];

        const registry = getCanvasTabRegistry();
        const store = new CanvasStore(new InMemorySeedAdapter());
        await store.load();
        const root = this.api.createRoot(mount);
        let active = true;
        let scheduled = false;
        const getAccessToken = getAccessTokenFromModuleApi(this.api);
        const render = (): void =>
            root.render(
                <CanvasShell api={this.api} tasks={store.tasks} registry={registry} getAccessToken={getAccessToken} />,
            );
        const scheduleRender = (): void => {
            if (!active || scheduled) return;
            scheduled = true;
            window.queueMicrotask(() => {
                if (!active) return;
                render();
                scheduled = false;
            });
        };
        const dispose = (): void => {
            if (!active) return;
            active = false;
            window.removeEventListener("seventwos:canvas-tab-registered", scheduleRender);
            try {
                root.unmount();
            } catch {
                // Teardown is idempotent if another owner already unmounted this root.
            }
            const currentOwner = mount[ownerKey];
            if (isCanvasOwner(currentOwner) && currentOwner.root === root) delete mount[ownerKey];
        };
        mount[ownerKey] = { root, dispose };
        window.addEventListener("seventwos:canvas-tab-registered", scheduleRender);
        scheduleRender();
    }
}
export default SeventwosCanvasModule satisfies ModuleFactory;
