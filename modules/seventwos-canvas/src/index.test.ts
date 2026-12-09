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
vi.mock("./components/CanvasShell", () => ({ CanvasShell: (): ReactNode => null }));

describe("SeventwosCanvasModule", () => {
    beforeEach(() => {
        document.body.replaceChildren();
        delete (window as any)[Symbol.for("seventwos.canvasTabRegistry")];
        delete (window as any)[Symbol.for("seventwos.pendingCanvasTabs")];
        document.documentElement.className = "";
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
            component,
        });
        const host = document.createElement("div");
        document.body.append(host);
        const api = { rootNode: host, createRoot: vi.fn(() => ({ render: vi.fn() })), getAccessToken };

        await new SeventwosCanvasModule(api as never).load();

        expect(getCanvasTabRegistry().list("small")).not.toContainEqual(
            expect.objectContaining({ id: "calendar" }),
        );
        expect(getCanvasTabRegistry().list("medium")).toContainEqual(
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

    it("uses current-session authentication from the module API", async () => {
        const host = document.createElement("div");
        document.body.append(host);
        const getItem = vi.spyOn(Storage.prototype, "getItem");
        const getAccessToken = vi.fn(() => "module-token");
        const render = vi.fn();
        const api = { rootNode: host, createRoot: vi.fn(() => ({ render })), getAccessToken };

        await new SeventwosCanvasModule(api as never).load();
        await new Promise((resolve) => setTimeout(resolve));

        expect(getItem).not.toHaveBeenCalled();
        const canvas = render.mock.calls[0][0];
        expect(canvas.props.getAccessToken()).toBe("module-token");
        expect(getAccessToken).toHaveBeenCalledOnce();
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

        expect(() => canvas.props.getAccessToken()).toThrow(
            "The module API does not provide current-session authentication for Files & Memory.",
        );
    });

    it("does not treat unsupported client fields as module authentication", async () => {
        const host = document.createElement("div");
        document.body.append(host);
        const getAccessToken = vi.fn(() => "client-token");
        const render = vi.fn();
        const api = {
            rootNode: host,
            createRoot: vi.fn(() => ({ render })),
            client: { getAccessToken },
        };

        await new SeventwosCanvasModule(api as never).load();
        await vi.waitFor(() => expect(render).toHaveBeenCalledOnce());

        const canvas = render.mock.calls[0][0];
        expect(() => canvas.props.getAccessToken()).toThrow(
            "The module API does not provide current-session authentication for Files & Memory.",
        );
        expect(getAccessToken).not.toHaveBeenCalled();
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
