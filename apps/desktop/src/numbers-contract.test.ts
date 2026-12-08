/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { defaultNumber } from "../../../packages/shared-components/src/core/utils/numbers.js";

describe("defaultNumber upstream contract", () => {
    it("falls back for values which are not finite primitive numbers", () => {
        const fallback = 42;

        for (const input of [
            null,
            undefined,
            Number.NaN,
            Number.POSITIVE_INFINITY,
            Number.NEGATIVE_INFINITY,
            "24",
            true,
            false,
            new Number(24),
        ]) {
            expect(defaultNumber(input, fallback)).toBe(fallback);
        }
    });

    it.each([-24, -3.5, -0, 0, 3.5, 24])("preserves the finite number %s", (input) => {
        expect(defaultNumber(input, 42)).toBe(input);
    });
});
