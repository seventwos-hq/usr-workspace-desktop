/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it } from "vitest";
import { KINDS, MAX_ROWS, parseViz, parseVizMessage, VIZ_TYPE } from "./schema";
const base = { type: VIZ_TYPE, version: 1, kind: "bar", columns: ["Name", "Value"], rows: [["North", 3]] };
describe("viz schema", () => {
    it.each(KINDS)("accepts %s", (kind) => expect(parseViz({ ...base, kind })).toMatchObject({ kind }));
    it("accepts exactly 2000 rows and rejects 2001", () => {
        expect(
            parseViz({ ...base, columns: ["n"], rows: Array.from({ length: MAX_ROWS }, (_, i) => [i]) }).rows,
        ).toHaveLength(MAX_ROWS);
        expect(() => parseViz({ ...base, rows: Array.from({ length: MAX_ROWS + 1 }, () => ["x", 1]) })).toThrow();
    });
    it.each([
        "https://bad.test",
        "<img onerror=bad>",
        "=SUM(A1)",
        "${process}",
        "&lt;script&gt;",
        "left\u202eright",
        "a\u007fb",
        "a\u0085b",
        "+1*2",
        "-1+1",
        "http:x",
        "Total: https:x",
        "&amp;lt;script&amp;gt;",
    ])("rejects unsafe text %s", (bad) => expect(() => parseViz({ ...base, rows: [[bad, 1]] })).toThrow());
    it.each(["-12.5%", "+42", "-5%", "-5.5", "+5%", "Total:5", "North - South"])(
        "permits parity-approved plain text %s",
        (safe) => expect(() => parseViz({ ...base, rows: [[safe, 1]] })).not.toThrow(),
    );
    it.each([
        "-cmd|calc",
        "+SUM(A1)",
        "-abc",
        "-5+5",
        "+1*2",
        "-1/2",
        "-1e+2",
        "-A1",
        "+",
        "-",
        "Total:https://example.test",
    ])("rejects parity-unsafe signed/scheme text %s", (bad) =>
        expect(() => parseViz({ ...base, rows: [[bad, 1]] })).toThrow(),
    );
    it("rejects non-scalars, finite-number violations, versions and unknown fields", () => {
        for (const patch of [
            { rows: [[{ x: 1 }, 1]] },
            { version: 2 },
            { html: "x" },
            { rows: [["x", Infinity]] },
            { rows: [["x"]] },
        ])
            expect(() => parseViz({ ...base, ...patch })).toThrow();
    });
    it("extracts only a whole viz JSON body", () => {
        expect(parseVizMessage(JSON.stringify(base))).toBeTruthy();
        expect(parseVizMessage(`before ${JSON.stringify(base)}`)).toBeUndefined();
        expect(parseVizMessage('{"type":"other"}')).toBeUndefined();
    });
});
