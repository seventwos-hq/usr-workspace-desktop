/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";
import type { Api } from "@element-hq/element-web-module-api";
import VizModule from "./index";
describe("VizModule", () => {
    it("registers a safe message renderer", async () => {
        const registerMessageRenderer = vi.fn(),
            api = { customComponents: { registerMessageRenderer } } as unknown as Api;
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
});
