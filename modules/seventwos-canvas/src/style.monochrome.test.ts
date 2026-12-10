/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(path.resolve(process.cwd(), "src/style.css"), "utf8");

function channels(hex: string): number[] {
    const value = hex.slice(1);
    const expanded =
        value.length === 3 || value.length === 4 ? [...value].map((channel) => channel + channel).join("") : value;
    return [0, 2, 4].map((offset) => Number.parseInt(expanded.slice(offset, offset + 2), 16));
}

describe("Canvas monochrome style contract", () => {
    it("uses only neutral literal colors, including token fallbacks", () => {
        const literals = css.match(/#[\da-f]{3,8}\b/gi) ?? [];
        expect(literals.length).toBeGreaterThan(0);
        for (const literal of literals) {
            const [red, green, blue] = channels(literal);
            expect([green, blue], `${literal} must not introduce a hue`).toEqual([red, red]);
        }
    });

    it("routes Canvas surface, text and border paints through tokens", () => {
        const paintDeclarations = css
            .split("\n")
            .map((line) => line.trim())
            .filter((line) =>
                /^(?:color|background(?:-color)?|border(?:-(?:top|right|bottom|left))?-color)\s*:/.test(line),
            );
        expect(paintDeclarations.length).toBeGreaterThan(20);
        const violations = paintDeclarations.filter(
            (declaration) =>
                !declaration.includes("var(--") && !/\b(?:none|transparent|currentColor|inherit)\b/.test(declaration),
        );
        expect(violations).toEqual([]);
    });
});
