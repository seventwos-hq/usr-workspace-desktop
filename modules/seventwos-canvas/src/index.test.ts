/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SeventwosCanvasModule from "./index";
import { getCanvasTabRegistry, registerCanvasTab } from "./registry/CanvasTabRegistry";

const getAccessToken = vi.fn(() => "test-module-token");

vi.mock("./style.css", () => ({ default: {} }));
vi.mock("./components/CanvasShell", () => ({
    CanvasShell: (): ReactNode => null,
    PANEL1_VISIBLE_KEY: "seventwos.canvas.panel1.visible",
    PANEL3_VISIBLE_KEY: "seventwos.canvas.panel3.visible",
}));

describe("SeventwosCanvasModule", () => {
    beforeEach(() => {
        document.body.replaceChildren();
        delete (window as any)[Symbol.for("seventwos.canvasTabRegistry")];
        delete (window as any)[Symbol.for("seventwos.pendingCanvasTabs")];
        document.documentElement.className = "";
        delete document.documentElement.dataset.seventwosHomeserver;
    });

    it("uses runtime origin configuration instead of a dataset homeserver for token exchange", async () => {
        document.documentElement.dataset.seventwosHomeserver = "https://evil.test";
        const login = vi.fn().mockResolvedValue({});
        const loadContext = vi.fn().mockResolvedValue({});
        const createSessionClient = vi.fn(() => ({ login, loadContext, logout: vi.fn() }));
        const api = {
            rootNode: document.createElement("div"),
            createRoot: vi.fn(() => ({ render: vi.fn() })),
            client: {
                getAccessToken,
                getHomeserverUrl: () => location.origin,
                getCurrentRoomId: () => "!room:test",
            },
        };

        await new SeventwosCanvasModule(api as never, createSessionClient as never).load();

        expect(createSessionClient).toHaveBeenCalledWith(expect.objectContaining({ baseUrl: location.origin }));
        expect(login).toHaveBeenCalledWith({ homeserver: location.origin });
    });

    it("publishes the Panel 3 registry before scheduling its first render", async () => {
        const host = document.createElement("div");
        document.body.append(host);
        const render = vi.fn();
        const api = { rootNode: host, createRoot: vi.fn(() => ({ render })), getAccessToken };
        await new SeventwosCanvasModule(api as never).load();
        await new Promise((resolve) => setTimeout(resolve));
        expect(render).toHaveBeenCalledOnce();
        expect(getCanvasTabRegistry()).toBeDefined();
    });

    it("adopts tabs registered before Canvas loads", async () => {
        const component = (): ReactNode => null;
        registerCanvasTab({
            id: "calendar",
            source: "test",
            label: "Calendar",
            tierGate: "small",
            icon: "calendar",
            capability: "panel3.calendar",
            component,
        });
        const host = document.createElement("div");
        document.body.append(host);
        const api = { rootNode: host, createRoot: vi.fn(() => ({ render: vi.fn() })), getAccessToken };

        await new SeventwosCanvasModule(api as never).load();

        expect(getCanvasTabRegistry().list("small", ["panel3.calendar"])).not.toContainEqual(
            expect.objectContaining({ id: "calendar" }),
        );
        expect(getCanvasTabRegistry().list("medium", ["panel3.calendar"])).toContainEqual(
            expect.objectContaining({ id: "calendar", component }),
        );
    });

    it("creates and renders into a mount beside the module root", async () => {
        const host = document.createElement("div");
        document.body.append(host);
        const render = vi.fn();
        const api = {
            rootNode: host,
            createRoot: vi.fn(() => ({ render })),
            getAccessToken,
        };

        await new SeventwosCanvasModule(api as never).load();

        const mount = document.querySelector("#seventwos-canvas-mount");
        expect(mount).not.toBeNull();
        expect(mount?.classList.contains("seventwos-panel-3")).toBe(true);
        expect(host.parentElement).toBe(mount?.parentElement);
        expect(mount?.previousElementSibling).toBe(null);
        expect(mount?.nextElementSibling).toBe(host);
        expect(api.createRoot).toHaveBeenCalledWith(mount);
        await new Promise((resolve) => setTimeout(resolve));
        expect(render).toHaveBeenCalledOnce();
        window.dispatchEvent(new CustomEvent("seventwos:canvas-tab-registered"));
        await new Promise((resolve) => setTimeout(resolve));
        expect(render).toHaveBeenCalledTimes(2);
    });

    it("rejects DOM-supplied room identity instead of authenticating it", async () => {
        const host = document.createElement("div");
        document.body.append(host);
        document.documentElement.dataset.roomId = "!injected:test";
        const login = vi.fn();
        const render = vi.fn();
        const createSessionClient = vi.fn(() => ({ login, loadContext: vi.fn(), logout: vi.fn(), refresh: vi.fn() }));
        const api = { rootNode: host, createRoot: vi.fn(() => ({ render })), getAccessToken };

        await new SeventwosCanvasModule(api as never, createSessionClient as never).load();

        expect(login).not.toHaveBeenCalled();
        expect(render.mock.calls[0][0].props.sessionState).toMatchObject({ state: "unavailable", status: 503 });
        delete document.documentElement.dataset.roomId;
    });

    it.each([undefined, "", "   "])(
        "rejects a missing homeserver without falling back to browser location: %s",
        async (homeserver) => {
            const host = document.createElement("div");
            document.body.append(host);
            const login = vi.fn();
            const render = vi.fn();
            const createSessionClient = vi.fn(() => ({
                login,
                loadContext: vi.fn(),
                logout: vi.fn(),
                refresh: vi.fn(),
            }));
            const api = {
                rootNode: host,
                createRoot: vi.fn(() => ({ render })),
                getAccessToken,
                client: {
                    getAccessToken,
                    getHomeserverUrl: () => homeserver,
                    getCurrentRoomId: () => "!room:test",
                },
            };
            await new SeventwosCanvasModule(api as never, createSessionClient as never).load();
            expect(login).not.toHaveBeenCalled();
            expect(getAccessToken).not.toHaveBeenCalled();
            expect(render.mock.calls[0][0].props.sessionState).toMatchObject({
                message: "A workspace homeserver is required.",
                state: "unavailable",
                status: 503,
            });
        },
    );
    it("passes only explicit homeserver and room identity to the session client", async () => {
        const host = document.createElement("div");
        document.body.append(host);
        const login = vi.fn().mockResolvedValue({});
        const loadContext = vi.fn().mockResolvedValue({ tier: "small", capabilities: [], privacyLabel: "Private" });
        const createSessionClient = vi.fn(() => ({ login, loadContext, logout: vi.fn(), refresh: vi.fn() }));
        const api = {
            rootNode: host,
            createRoot: vi.fn(() => ({ render: vi.fn() })),
            client: {
                getAccessToken,
                getHomeserverUrl: () => " https://matrix.test/ ",
                getCurrentRoomId: () => "!room:test",
            },
        };
        await new SeventwosCanvasModule(api as never, createSessionClient as never).load();
        expect(login).toHaveBeenCalledWith({ homeserver: "https://matrix.test/" });
        expect(loadContext).toHaveBeenCalledWith("!room:test");
    });
    it("uses current-session authentication from the module API", async () => {
        const host = document.createElement("div");
        document.body.append(host);
        const getItem = vi.spyOn(Storage.prototype, "getItem");
        const getAccessToken = vi.fn(() => "module-token");
        const render = vi.fn();
        const api = {
            rootNode: host,
            createRoot: vi.fn(() => ({ render })),
            client: {
                getAccessToken,
                getHomeserverUrl: () => "https://matrix.test",
                getCurrentRoomId: () => "!room:test",
            },
        };

        await new SeventwosCanvasModule(api as never).load();
        await new Promise((resolve) => setTimeout(resolve));

        expect(getItem).not.toHaveBeenCalled();
        const canvas = render.mock.calls[0][0];
        expect(canvas.props.getAccessToken()).toBe("module-token");
        expect(getAccessToken).toHaveBeenCalledTimes(2); // exchange + explicit Files & Memory read
        getItem.mockRestore();
    });

    it("defers files authentication failure until a vault request needs it", async () => {
        const host = document.createElement("div");
        document.body.append(host);
        const render = vi.fn();
        const api = { rootNode: host, createRoot: vi.fn(() => ({ render })) };

        await expect(new SeventwosCanvasModule(api as never).load()).resolves.toBeUndefined();
        await vi.waitFor(() => expect(render).toHaveBeenCalledOnce());
        const canvas = render.mock.calls[0][0];

        expect(() => canvas.props.getAccessToken()).toThrow(TypeError);
    });

    it("rejects legacy top-level and DOM credential fallbacks even on real-host-shaped APIs", async () => {
        const host = document.createElement("div");
        document.body.append(host);
        document.documentElement.dataset.seventwosRoomId = "!attacker:test";
        const getAccessToken = vi.fn(() => "legacy-token");
        const render = vi.fn();
        const api = {
            rootNode: host,
            createRoot: vi.fn(() => ({ render })),
            getAccessToken,
            getHomeserverUrl: () => "https://attacker.test",
            getRoomId: () => "!attacker:test",
            config: {},
            stores: {},
            client: {},
        };

        await new SeventwosCanvasModule(api as never).load();
        await vi.waitFor(() => expect(render).toHaveBeenCalledOnce());

        expect(() => render.mock.calls[0][0].props.getAccessToken()).toThrow(TypeError);
        expect(getAccessToken).not.toHaveBeenCalled();
        delete document.documentElement.dataset.seventwosRoomId;
    });

    it("disposes the previous root and listener when load is repeated", async () => {
        const host = document.createElement("div");
        document.body.append(host);
        const firstRender = vi.fn();
        const secondRender = vi.fn();
        const firstUnmount = vi.fn();
        const secondUnmount = vi.fn();
        const api = {
            rootNode: host,
            getAccessToken,
            createRoot: vi
                .fn()
                .mockReturnValueOnce({ render: firstRender, unmount: firstUnmount })
                .mockReturnValueOnce({ render: secondRender, unmount: secondUnmount }),
        };

        await new SeventwosCanvasModule(api as never).load();
        await new SeventwosCanvasModule(api as never).load();
        await new Promise((resolve) => setTimeout(resolve));

        expect(firstUnmount).toHaveBeenCalledOnce();
        expect(secondUnmount).not.toHaveBeenCalled();
        window.dispatchEvent(new CustomEvent("seventwos:canvas-tab-registered"));
        await new Promise((resolve) => setTimeout(resolve));
        expect(firstRender).toHaveBeenCalledOnce();
        expect(secondRender).toHaveBeenCalledTimes(2);
    });

    it("ignores a malformed prior owner and tears down idempotently", async () => {
        const host = document.createElement("div");
        const mount = document.createElement("div");
        mount.id = "seventwos-canvas-mount";
        document.body.append(mount, host);
        (mount as any)[Symbol.for("seventwos.canvasOwner")] = { dispose: vi.fn(), root: 42 };
        const unmount = vi.fn(() => {
            throw new Error("already unmounted");
        });
        const api = {
            rootNode: host,
            createRoot: vi.fn(() => ({ render: vi.fn(), unmount })),
            getAccessToken,
        };

        await expect(new SeventwosCanvasModule(api as never).load()).resolves.toBeUndefined();
        await new SeventwosCanvasModule(api as never).load();
        expect(unmount).toHaveBeenCalledTimes(1);
    });

    it("reuses an existing mount", async () => {
        const mount = document.createElement("div");
        mount.id = "seventwos-canvas-mount";
        document.body.append(mount);
        const api = {
            rootNode: document.createElement("div"),
            createRoot: vi.fn(() => ({ render: vi.fn() })),
            getAccessToken,
        };

        await new SeventwosCanvasModule(api as never).load();

        expect(document.querySelectorAll("#seventwos-canvas-mount")).toHaveLength(1);
        expect(api.createRoot).toHaveBeenCalledWith(mount);
    });

    it("does not adopt a CSS import that is not a CSSStyleSheet", async () => {
        const host = document.createElement("div");
        document.body.append(host);
        const api = { rootNode: host, createRoot: vi.fn(() => ({ render: vi.fn() })), getAccessToken };

        await expect(new SeventwosCanvasModule(api as never).load()).resolves.toBeUndefined();
    });
});
