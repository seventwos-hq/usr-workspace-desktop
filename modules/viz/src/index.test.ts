/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "@element-hq/element-web-module-api";

import { SIGNED_THEMES, TEST_PUBLIC_KEY } from "../fixtures/signed-themes";
import VizModule from "./index";
import { CONFIG_KEY } from "./config";

function makeApi(mode: "light" | "dark"): Api {
    return {
        config: {
            get: vi.fn().mockReturnValue({
                theme_url: "https://theme.example.test/current.json",
                mode,
                trusted_keys: { "s2-theme-2026-v1": TEST_PUBLIC_KEY },
            }),
        },
        customComponents: {
            registerMessageRenderer: vi.fn(),
        },
        rootNode: document.createElement("main"),
    } as unknown as Api;
}

afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

describe("VizModule", () => {
    it("registers a safe message renderer", async () => {
        const registerMessageRenderer = vi.fn(),
            api = {
                config: { get: vi.fn().mockReturnValue(undefined) },
                customComponents: { registerMessageRenderer },
            } as unknown as Api;
        await new VizModule(api).load();
        expect(registerMessageRenderer).toHaveBeenCalledOnce();
        const [filter, renderer, hints] = registerMessageRenderer.mock.calls[0];
        const body = JSON.stringify({
            type: "com.seventwos.viz",
            version: 1,
            kind: "bar",
            columns: ["x"],
            rows: [[1]],
        });
        expect(filter({ content: { body } })).toBe(true);
        expect(filter({ content: { body: "hello" } })).toBe(false);
        expect(filter({ content: { body: body.replace("bar", "bad") } })).toBe(false);
        expect(renderer({ mxEvent: { content: { body } } })).toBeTruthy();
        expect(hints.allowDownloadingMedia).toBeTypeOf("function");
    });

    it.each(["light", "dark"] as const)("applies a signed %s theme and exposes an accessible status", async (mode) => {
        vi.stubGlobal(
            "fetch",
            vi.fn().mockResolvedValue(
                new Response(JSON.stringify(SIGNED_THEMES[mode]), {
                    headers: { "content-type": "application/json" },
                }),
            ),
        );
        const api = makeApi(mode);
        document.body.append(api.rootNode);

        await new VizModule(api).load();

        const host = document.querySelector<HTMLElement>('[data-testid="s2dl-viz"]');
        const status = host?.querySelector<HTMLElement>('[role="status"]');
        expect(host?.dataset.s2dlThemeMode).toBe(mode);
        expect(host?.dataset.s2dlThemeStatus).toBe("active");
        expect(status?.getAttribute("aria-live")).toBe("polite");
        expect(status?.textContent).toContain(`Signed S2DL ${mode} theme active`);
    });

    it("exposes tamper failure and retains neutral module state", async () => {
        const tampered = structuredClone(SIGNED_THEMES.light);
        tampered.payload.colors.blue = "oklch(0.20 0.18 255)" as "oklch(0.58 0.18 255)";
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(tampered))));
        const api = makeApi("light");
        document.body.append(api.rootNode);

        await new VizModule(api).load();

        const host = document.querySelector<HTMLElement>('[data-testid="s2dl-viz"]');
        const status = host?.querySelector<HTMLElement>('[role="status"]');
        expect(host?.dataset.s2dlThemeMode).toBe("neutral");
        expect(host?.dataset.s2dlThemeError).toBe("invalid-signature");
        expect(status?.textContent).toContain("invalid-signature");
        expect(status?.textContent).toContain("Neutral theme active");
    });

    it("does not claim theme success for invalid configuration", async () => {
        const api = {
            config: {
                get: vi.fn().mockReturnValue({ theme_url: "javascript:alert(1)" }),
            },
            customComponents: {
                registerMessageRenderer: vi.fn(),
            },
            rootNode: document.createElement("main"),
        } as unknown as Api;
        document.body.append(api.rootNode);

        await new VizModule(api).load();

        const host = document.querySelector<HTMLElement>('[data-testid="s2dl-viz"]');
        expect(host?.dataset.s2dlThemeError).toBe("config-invalid");
        expect(host?.textContent).toContain("Neutral theme active");
        expect(api.config.get).toHaveBeenCalledWith(CONFIG_KEY);
    });
});
