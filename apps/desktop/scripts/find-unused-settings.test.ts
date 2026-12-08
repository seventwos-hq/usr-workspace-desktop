/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { isUsedOutsideSettings, type GitGrepRunner } from "../../../scripts/find-unused-settings.ts";

const runWithStatus = (status: number): GitGrepRunner => {
    return (_file, args, options): Buffer => {
        expect(args.slice(0, 3)).toEqual(["grep", "-F", "-q"]);
        expect(options.cwd).toBe(".");
        if (status === 0) return Buffer.from("");

        const error = new Error(`git grep failed with status ${status}`) as Error & { status: number };
        error.status = status;
        throw error;
    };
};

describe("isUsedOutsideSettings", () => {
    it("treats git grep status 0 as used", () => {
        expect(isUsedOutsideSettings(["setting"], runWithStatus(0), ".")).toBe(true);
    });

    it("treats git grep status 1 as unused", () => {
        expect(isUsedOutsideSettings(["setting"], runWithStatus(1), ".")).toBe(false);
    });

    it("throws with context for git grep status 128", () => {
        expect(() => isUsedOutsideSettings(["setting"], runWithStatus(128), ".")).toThrow(
            /git grep failed while checking setting usage.*status 128/s,
        );
    });

    it("throws for other git grep failure statuses", () => {
        expect(() => isUsedOutsideSettings(["setting"], runWithStatus(2), ".")).toThrow(/status 2/);
    });

    it("throws for failures without a git status", () => {
        const failure = new Error("spawn failed");
        const runner: GitGrepRunner = () => {
            throw failure;
        };

        expect(() => isUsedOutsideSettings(["setting"], runner, ".")).toThrow(
            /git grep failed while checking setting usage/,
        );
    });
});
