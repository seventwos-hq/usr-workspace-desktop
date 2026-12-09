/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import { isMainModule, parseLinkConfigLine } from "../../../scripts/pnpm-link.js";

describe("pnpm-link entry point detection", () => {
    it("recognizes a symlinked CLI invocation", () => {
        const directory = mkdtempSync(path.join(tmpdir(), "pnpm-link-"));
        const target = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../scripts/pnpm-link.ts");
        const link = path.join(directory, "pnpm-link");
        symlinkSync(target, link);

        expect(isMainModule(link, pathToFileURL(target).href)).toBe(true);
    });

    it("handles missing paths safely", () => {
        expect(isMainModule(path.join(tmpdir(), "missing-pnpm-link"), import.meta.url)).toBe(false);
        expect(isMainModule(undefined, import.meta.url)).toBe(false);
    });
});

describe("pnpm-link config parsing", () => {
    it("preserves equals signs in the target remainder", () => {
        expect(parseLinkConfigLine("matrix-js-sdk=../matrix-js-sdk=with=equals", 1)).toEqual({
            dependency: "matrix-js-sdk",
            targetPath: "../matrix-js-sdk=with=equals",
            directory: undefined,
        });
    });

    it("preserves the optional directory field", () => {
        expect(parseLinkConfigLine("matrix-js-sdk=../matrix-js-sdk=apps/desktop", 2)).toEqual({
            dependency: "matrix-js-sdk",
            targetPath: "../matrix-js-sdk",
            directory: "apps/desktop",
        });
    });

    it.each(["matrix-js-sdk", "=../matrix-js-sdk", "matrix-js-sdk=", "matrix-js-sdk=target="])(
        "rejects malformed fields in %j",
        (line) => {
            expect(() => parseLinkConfigLine(line, 7)).toThrowError(/line 7.*DEPENDENCY=TARGET(?:=DIRECTORY)?/);
        },
    );
});
