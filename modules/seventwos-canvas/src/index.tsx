/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import type { Root } from "react-dom/client";
import type { Module, Api, ModuleFactory } from "@element-hq/element-web-module-api";
import { Panel3SessionClient, Panel3SessionError, type WorkspaceContext } from "./session/Panel3SessionClient";
import { CanvasShell, type CanvasShellProps, type CanvasSessionState } from "./components/CanvasShell";
import { getCanvasTabRegistry } from "./registry/CanvasTabRegistry";
import { InMemorySeedAdapter, CanvasStore } from "./store/CanvasStore";
import style from "./style.css" with { type: "css" };

const ownerKey = Symbol.for("seventwos.canvasOwner");
type CanvasOwner = { root: Root; dispose(): void };
type OwnedCanvasMount = HTMLElement & { [ownerKey]?: unknown };
type AccessTokenApi = Api & {
    getAccessToken?: () => string | undefined | Promise<string | undefined>;
};
type WorkspaceApi = AccessTokenApi & { getHomeserverUrl?: () => string; getRoomId?: () => string };

function workspaceLocation(api: WorkspaceApi): { homeserver: string; roomId: string } {
    const host = document.documentElement;
    const expectedHomeserver = api.getHomeserverUrl?.() || location.origin;
    const configuredHomeserver = host.dataset.seventwosHomeserver;
    let homeserver = expectedHomeserver;
    if (configuredHomeserver) {
        try {
            if (new URL(configuredHomeserver).origin !== new URL(expectedHomeserver).origin) {
                throw new Error("origin mismatch");
            }
            homeserver = configuredHomeserver;
        } catch {
            throw new Panel3SessionError("The workspace homeserver is invalid.", 503, "SERVICE_UNAVAILABLE", "unavailable");
        }
    }
    const roomId = api.getRoomId?.() || host.dataset.seventwosRoomId || host.dataset.roomId;
    if (!roomId) throw new Panel3SessionError("A workspace room is required.", 503, "SERVICE_UNAVAILABLE", "unavailable");
    return { homeserver, roomId };
}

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
    public constructor(private readonly api: Api, private readonly createSessionClient = (options: ConstructorParameters<typeof Panel3SessionClient>[0]) => new Panel3SessionClient(options)) {}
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
        const client = this.createSessionClient({ getMatrixAccessToken: getAccessToken });
        let context: WorkspaceContext | undefined;
        let sessionState: CanvasSessionState | undefined;
        const render = (): void => {
            const shellProps: CanvasShellProps = { api: this.api, tasks: store.tasks, registry, getAccessToken, tier: context?.tier ?? "small", capabilities: context?.capabilities, privacyLabel: context?.privacyLabel, sessionState };
            root.render(<CanvasShell {...shellProps} onRetry={() => void authenticate()} onReauthenticate={() => void authenticate()} />);
        };
        const authenticate = async (): Promise<void> => {
            sessionState = undefined;
            try {
                const location = workspaceLocation(this.api);
                await client.login({ homeserver: location.homeserver });
                context = await client.loadContext(location.roomId);
            } catch (error) {
                sessionState = error instanceof Panel3SessionError
                    ? { state: error.state, status: error.status, message: error.message }
                    : { state: "error", message: "The workspace could not be loaded." };
            }
            render();
        };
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
        await authenticate();
    }
}
export default SeventwosCanvasModule satisfies ModuleFactory;
