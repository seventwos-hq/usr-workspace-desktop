/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "@element-hq/element-web-module-api";
import { S2DL_MAX_ENVELOPE_BYTES } from "@seventwos/seventwos-canvas/theme";

import { SIGNED_THEMES, TEST_PUBLIC_KEY } from "../fixtures/signed-themes";
import VizModule from "./index";
import { CONFIG_KEY, parseVizConfig } from "./config";
import { readEnvelope } from "./theme";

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
    it.each([
        "http://theme.example.test/current.json",
        "https://localhost/current.json",
        "https://127.0.0.1/current.json",
        "https://2130706433/current.json",
        "https://10.0.0.1/current.json",
        "https://172.31.255.255/current.json",
        "https://192.168.1.1/current.json",
        "https://169.254.169.254/current.json",
        "https://[::1]/current.json",
        "https://[::ffff:127.0.0.1]/current.json",
        "https://[fd00::1]/current.json",
        "https://[fe80::1]/current.json",
    ])("rejects a non-public or insecure theme URL: %s", (theme_url) => {
        expect(() =>
            parseVizConfig({
                theme_url,
                mode: "light",
                trusted_keys: { "s2-theme-2026-v1": TEST_PUBLIC_KEY },
            }),
        ).toThrow("Viz theme_url must use HTTPS and a public host");
    });

    it("accepts an HTTPS theme URL on a public host", () => {
        expect(() =>
            parseVizConfig({
                theme_url: "https://theme.example.test/current.json",
                mode: "light",
                trusted_keys: { "s2-theme-2026-v1": TEST_PUBLIC_KEY },
            }),
        ).not.toThrow();
    });

    it("preserves received bytes when truncating an oversize response", async () => {
        const source = Uint8Array.from({ length: S2DL_MAX_ENVELOPE_BYTES + 2 }, (_, index) => index % 251);

        const received = await readEnvelope(new Response(source));

        expect(received).toEqual(source.subarray(0, S2DL_MAX_ENVELOPE_BYTES + 1));
        expect(received).not.toEqual(new Uint8Array(received.length).fill(0x20));
    });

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

    it("uses neutral values instead of serializing CSS declaration injection", async () => {
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(SIGNED_THEMES.light))));
        const getPropertyValue = CSSStyleDeclaration.prototype.getPropertyValue;
        vi.spyOn(CSSStyleDeclaration.prototype, "getPropertyValue").mockImplementation(function (
            this: CSSStyleDeclaration,
            name,
        ) {
            if (name === "--s2dl-color-blue") return "red;--s2dl-injected:yes}";
            return getPropertyValue.call(this, name);
        });
        const api = makeApi("light");
        document.body.append(api.rootNode);

        await new VizModule(api).load();

        const host = document.querySelector<HTMLElement>('[data-testid="s2dl-viz"]');
        const declarations = host?.querySelector("style")?.textContent;
        expect(declarations).toContain("--s2dl-color-blue:#1d4ed8");
        expect(declarations).not.toContain("s2dl-injected");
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
