/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { expect, describe, it, beforeEach, afterEach, vi } from "vitest";

import { _t } from "./language-helper.js";

vi.mock("counterpart", () => ({
    default: {
        translate: vi.fn(),
    },
}));

// _t accepts TranslationKey values generated from en_EN.json; the helper itself
// only forwards the string to counterpart, so tests use a representative key.
const KEY = "action|close" as Parameters<typeof _t>[0];

const { default: counterpart } = await import("counterpart");

describe("_t", () => {
    beforeEach(() => {
        vi.mocked(counterpart.translate).mockReset();
        vi.mocked(counterpart.translate).mockImplementation((key) => `T:${String(key)}`);
        vi.spyOn(console, "warn").mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("should reject prototype-chain keys without translating or polluting Object.prototype", () => {
        const dangerousKey = "__proto__.polluted" as Parameters<typeof _t>[0];

        expect(_t(dangerousKey, { count: 2 })).toBe(dangerousKey);
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        expect(counterpart.translate).not.toHaveBeenCalled();
        expect(console.warn).toHaveBeenCalledWith(
            "Blocked translation key containing a prototype-chain segment: __proto__.polluted",
        );
    });

    it("should reject prototype-chain keys using the '|' separator (counterpart split)", () => {
        for (const dangerousKey of ["foo|__proto__", "__proto__|x", "a|constructor|x", "a.b|prototype"]) {
            const k = dangerousKey as Parameters<typeof _t>[0];
            expect(_t(k, { count: 1 })).toBe(dangerousKey);
        }
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        expect(counterpart.translate).not.toHaveBeenCalled();
    });

    it("should translate a key with no variables", () => {
        expect(_t(KEY)).toBe(`T:${KEY}`);
        expect(counterpart.translate).toHaveBeenCalledTimes(1);
        expect(counterpart.translate).toHaveBeenCalledWith(KEY, {});
    });

    it("should pass substitutions through to counterpart", () => {
        _t(KEY, { count: 3, name: "Ada" });

        expect(counterpart.translate).toHaveBeenCalledWith(KEY, { count: 3, name: "Ada" });
    });

    it("should return the translated string from counterpart", () => {
        vi.mocked(counterpart.translate).mockReturnValue("Close");

        expect(_t(KEY)).toBe("Close");
    });

    it("should stringify undefined substitutions and warn instead of throwing", () => {
        _t(KEY, { count: undefined });

        expect(console.warn).toHaveBeenCalledWith(
            "safeCounterpartTranslate called with undefined interpolation name: count",
        );
        expect(counterpart.translate).toHaveBeenCalledWith(KEY, { count: "undefined" });
    });

    it("should stringify null substitutions and warn instead of throwing", () => {
        _t(KEY, { name: null as unknown as string });

        expect(console.warn).toHaveBeenCalledWith("safeCounterpartTranslate called with null interpolation name: name");
        expect(counterpart.translate).toHaveBeenCalledWith(KEY, { name: "null" });
    });

    it("should sanitize every undefined/null variable in a single call", () => {
        _t(KEY, { a: undefined, b: null as unknown as string, c: "ok" });

        expect(console.warn).toHaveBeenCalledTimes(2);
        expect(counterpart.translate).toHaveBeenCalledWith(KEY, { a: "undefined", b: "null", c: "ok" });
    });

    it("should not warn when all substitutions are defined", () => {
        _t(KEY, { count: 2, name: "Ada" });

        expect(console.warn).not.toHaveBeenCalled();
    });

    it("should leave a falsy but defined 0 substitution untouched", () => {
        _t(KEY, { count: 0 });

        expect(console.warn).not.toHaveBeenCalled();
        expect(counterpart.translate).toHaveBeenCalledWith(KEY, { count: 0 });
    });

    it("should fall back to the en locale when a pluralised key has no translation", () => {
        // First call (active locale) returns "", the fallback call returns the string.
        vi.mocked(counterpart.translate).mockReset();
        vi.mocked(counterpart.translate)
            .mockImplementationOnce(() => "")
            .mockImplementationOnce(() => "Fallback");

        expect(_t(KEY, { count: 4 })).toBe("Fallback");
        expect(counterpart.translate).toHaveBeenCalledTimes(2);
        expect(counterpart.translate).toHaveBeenLastCalledWith(KEY, { count: 4, locale: "en" });
    });

    it("should not attempt a fallback when a non-pluralised key is missing", () => {
        vi.mocked(counterpart.translate).mockReset();
        vi.mocked(counterpart.translate).mockReturnValue("");

        expect(_t(KEY, { name: "Ada" })).toBe("");
        // Without `count` the fallback branch is skipped.
        expect(counterpart.translate).toHaveBeenCalledTimes(1);
    });

    it("should not attempt a fallback when the pluralised key already translated", () => {
        vi.mocked(counterpart.translate).mockReturnValue("4 items");

        expect(_t(KEY, { count: 4 })).toBe("4 items");
        expect(counterpart.translate).toHaveBeenCalledTimes(1);
    });
});
