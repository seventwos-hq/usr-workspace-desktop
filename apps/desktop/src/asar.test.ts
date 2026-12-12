/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { expect, describe, it, beforeEach, vi } from "vitest";

vi.mock("./utils.js", () => ({ tryPaths: vi.fn() }));

// asar.ts derives `__dirname` from its own import.meta.url, so the search root is
// the apps/desktop/src directory of this checkout and candidates are joined to it.
const SRC_DIR = new URL(".", import.meta.url).pathname.replace(/\/$/, "");

const RESOLVED_PATH = "/opt/seventwos/resources/webapp.asar/";

type TryPaths = typeof import("./utils.js").tryPaths;
let tryPaths: TryPaths;

/**
 * asar.ts memoizes its promise in module scope, so each test loads a fresh module
 * instance via `vi.resetModules()` (as the existing protocol/ipc tests do) to get an
 * empty memo and a `tryPaths` spy that this instance will actually call.
 */
async function loadAsar(): Promise<typeof import("./asar.js").getAsarPath> {
    vi.resetModules();
    ({ tryPaths } = await import("./utils.js"));
    const { getAsarPath } = await import("./asar.js");
    return getAsarPath;
}

describe("getAsarPath", () => {
    beforeEach(() => {
        vi.resetModules();
    });

    it("should search for 'webapp' relative to the module directory", async () => {
        const getAsarPath = await loadAsar();
        vi.mocked(tryPaths).mockResolvedValue(RESOLVED_PATH);

        await getAsarPath();

        expect(tryPaths).toHaveBeenCalledTimes(1);
        expect(tryPaths).toHaveBeenCalledWith("webapp", SRC_DIR, expect.any(Array));
    });

    it("should try candidate paths in order: asar first, then bare directory", async () => {
        const getAsarPath = await loadAsar();
        vi.mocked(tryPaths).mockResolvedValue(RESOLVED_PATH);

        await getAsarPath();

        const [name, , candidates] = vi.mocked(tryPaths).mock.calls[0];

        expect(name).toBe("webapp");
        // Source checkout first, then the packaged application two levels up, then
        // the suffix-less variants which allow symlinking in a directory.
        expect(candidates).toEqual(["../webapp.asar", "../../webapp.asar", "../webapp", "../../webapp"]);
    });

    it("should resolve to the value returned by tryPaths", async () => {
        const getAsarPath = await loadAsar();
        vi.mocked(tryPaths).mockResolvedValue(RESOLVED_PATH);

        await expect(getAsarPath()).resolves.toBe(RESOLVED_PATH);
    });
});

describe("getAsarPath memoization", () => {
    it("should only call tryPaths once across repeated calls", async () => {
        const getAsarPath = await loadAsar();
        vi.mocked(tryPaths).mockResolvedValue(RESOLVED_PATH);

        const first = getAsarPath();
        const second = getAsarPath();
        const third = getAsarPath();

        // The memo caches the promise itself, so callers get an identical instance.
        expect(second).toBe(first);
        expect(third).toBe(first);
        expect(tryPaths).toHaveBeenCalledTimes(1);
        await expect(second).resolves.toBe(RESOLVED_PATH);
    });
});

describe("getAsarPath failure handling", () => {
    it("should propagate the error when no candidate path exists", async () => {
        const getAsarPath = await loadAsar();
        vi.mocked(tryPaths).mockRejectedValue(new Error("Failed to find webapp path"));

        await expect(getAsarPath()).rejects.toThrow("Failed to find webapp path");
    });

    it("should memoize the rejection so later calls do not re-search", async () => {
        const getAsarPath = await loadAsar();
        vi.mocked(tryPaths).mockRejectedValue(new Error("Failed to find webapp path"));

        await expect(getAsarPath()).rejects.toThrow("Failed to find webapp path");
        await expect(getAsarPath()).rejects.toThrow("Failed to find webapp path");

        expect(tryPaths).toHaveBeenCalledTimes(1);
    });
});
