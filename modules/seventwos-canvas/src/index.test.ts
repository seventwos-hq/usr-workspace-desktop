/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SeventwosCanvasModule from "./index";

vi.mock("./style.css", () => ({ default: {} }));
vi.mock("./components/CanvasShell", () => ({ CanvasShell: (): ReactNode => null }));

describe("SeventwosCanvasModule", () => {
    beforeEach(() => {
        document.body.replaceChildren();
    });

    it("creates and renders into a mount beside the module root", async () => {
        const host = document.createElement("div");
        document.body.append(host);
        const render = vi.fn();
        const api = {
            rootNode: host,
            createRoot: vi.fn(() => ({ render })),
        };

        await new SeventwosCanvasModule(api as never).load();

        const mount = document.querySelector("#seventwos-canvas-mount");
        expect(mount).not.toBeNull();
        expect(mount?.previousElementSibling).toBe(null);
        expect(mount?.nextElementSibling).toBe(host);
        expect(api.createRoot).toHaveBeenCalledWith(mount);
        expect(render).toHaveBeenCalledOnce();
    });

    it("reuses an existing mount", async () => {
        const mount = document.createElement("div");
        mount.id = "seventwos-canvas-mount";
        document.body.append(mount);
        const api = {
            rootNode: document.createElement("div"),
            createRoot: vi.fn(() => ({ render: vi.fn() })),
        };

        await new SeventwosCanvasModule(api as never).load();

        expect(document.querySelectorAll("#seventwos-canvas-mount")).toHaveLength(1);
        expect(api.createRoot).toHaveBeenCalledWith(mount);
    });

    it("does not adopt a CSS import that is not a CSSStyleSheet", async () => {
        const host = document.createElement("div");
        document.body.append(host);
        const api = { rootNode: host, createRoot: vi.fn(() => ({ render: vi.fn() })) };

        await expect(new SeventwosCanvasModule(api as never).load()).resolves.toBeUndefined();
    });
});
