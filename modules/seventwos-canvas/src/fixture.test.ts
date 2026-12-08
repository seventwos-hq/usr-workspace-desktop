/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it } from "vitest";
import { localIntake, resolveFixtureTier } from "./fixture";

describe("canvas fixture", () => {
    it.each([
        ["small", "small"],
        ["medium", "medium"],
        ["invalid", "small"],
        ["", "small"],
        [null, "small"],
    ])("resolves tier %s to %s", (input, expected) => {
        expect(resolveFixtureTier(input)).toBe(expected);
    });

    it("provides deterministic local Medium intake", async () => {
        await expect(localIntake(new File(["fixture text"], "fixture.txt", { type: "text/plain" }))).resolves.toEqual({
            text: "fixture text",
            tags: ["medium", "local-intake"],
            pipeline: ["local-text", "local-tags"],
        });
    });
});
