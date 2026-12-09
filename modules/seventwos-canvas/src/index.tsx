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
import { PlansSequencerAdapter, type PlansMutation } from "./store/PlansSequencerAdapter";
import style from "./style.css" with { type: "css" };

const ownerKey = Symbol.for("seventwos.canvasOwner");
type CanvasOwner = { root: Root; dispose(): void };
type OwnedCanvasMount = HTMLElement & { [ownerKey]?: unknown };
declare module "@element-hq/element-web-module-api" {
    interface ClientApi {
        getAccessToken(): string | undefined;
        getHomeserverUrl(): string;
        getCurrentRoomId(): string | undefined;
    }
}

function workspaceLocation(api: Api): { homeserver: string; roomId: string } {
    // Only a validated same-origin runtime configuration may select token exchange.
    let homeserver: string;
    try {
        const configured = api.client.getHomeserverUrl();
        const origin = typeof window === "undefined" ? undefined : window.location?.origin;
        const url = new URL(configured?.trim() || origin || "");
        if (
            !origin ||
            origin === "null" ||
            !["https:", "http:"].includes(url.protocol) ||
            url.username ||
            url.password ||
            url.search ||
            url.hash ||
            url.origin !== origin
        ) {
            throw new Error("Invalid homeserver origin");
        }
        homeserver = url.href.replace(/\/+$/, "");
    } catch {
        throw new Panel3SessionError("The workspace URL configuration is invalid.", 400, "INVALID_URL");
    }
    const roomId = api.client.getCurrentRoomId();
    if (!roomId)
        throw new Panel3SessionError("A workspace room is required.", 503, "SERVICE_UNAVAILABLE", "unavailable");
    return { homeserver, roomId };
}

function getAccessTokenFromModuleApi(api: Api): () => string | undefined {
    return () => api.client.getAccessToken();
}

function isCanvasOwner(value: unknown): value is CanvasOwner {
    if (!value || typeof value !== "object") return false;
    const candidate = value as Partial<CanvasOwner>;
    return typeof candidate.dispose === "function" && !!candidate.root && typeof candidate.root === "object";
}

class SeventwosCanvasModule implements Module {
    public static readonly moduleApiVersion = "^1.0.0 || ^2.0.0";
    public constructor(
        private readonly api: Api,
        private readonly createSessionClient = (options: ConstructorParameters<typeof Panel3SessionClient>[0]) =>
            new Panel3SessionClient(options),
    ) {}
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
        let store: PlansSequencerAdapter | undefined;
        const root = this.api.createRoot(mount);
        let active = true;
        let scheduled = false;
        const getAccessToken = getAccessTokenFromModuleApi(this.api);
        const client = this.createSessionClient({ baseUrl: location.origin, getMatrixAccessToken: getAccessToken });
        let context: WorkspaceContext | undefined;
        let sessionState: CanvasSessionState | undefined;
        const render = (): void => {
            const onMutate = async (mutation: PlansMutation): Promise<void> => {
                if (!store) throw new Error("The plan is not ready yet.");
                try {
                    await store.mutate(mutation);
                } catch (error) {
                    render();
                    throw error;
                }
                render();
            };
            const shellProps: CanvasShellProps = {
                api: this.api,
                tasks: store?.tasks,
                plans: store?.plans,
                onMutate: store ? onMutate : undefined,
                registry,
                getAccessToken,
                tier: context?.tier ?? "small",
                capabilities: context?.capabilities,
                privacyLabel: context?.privacyLabel,
                sessionState,
            };
            root.render(
                <CanvasShell
                    {...shellProps}
                    onRetry={() => void authenticate()}
                    onReauthenticate={() => void authenticate()}
                />,
            );
        };
        const authenticate = async (): Promise<void> => {
            sessionState = undefined;
            store = undefined;
            try {
                const location = workspaceLocation(this.api);
                await client.login({ homeserver: location.homeserver });
                context = await client.loadContext(location.roomId);
                store = new PlansSequencerAdapter({
                    baseUrl: window.location.origin,
                    roomId: location.roomId,
                    sessionId: context.sessionId,
                    csrfToken: () => client.csrfTokenValue(),
                });
                await store.load();
            } catch (error) {
                sessionState =
                    error instanceof Panel3SessionError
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
