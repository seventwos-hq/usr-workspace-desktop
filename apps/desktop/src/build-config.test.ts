/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { expect, describe, it, beforeEach, vi } from "vitest";
import { fs as memfs, vol } from "memfs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { allowsLegacyUserDataMigration, getBuildConfig } from "./build-config.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

vi.mock("node:fs", () => ({ default: memfs }));

beforeEach(() => {
    // Reset the state of the in-memory fs
    vol.reset();
});

describe("getBuildConfig", () => {
    it("should read fields from package.json correctly", () => {
        vol.fromJSON(
            {
                "../package.json": JSON.stringify({
                    electron_appId: "app.id",
                    electron_protocol: "proto",
                    electron_windows_cert_sn: "subject.name",
                }),
            },
            __dirname,
        );

        const config = getBuildConfig();
        expect(config.appId).toBe("app.id");
        expect(config.protocol).toBe("proto");
        expect(config.windowsCertSubjectName).toBe("subject.name");
    });

    it("uses defaults when package.json has no build fields", async () => {
        vol.fromJSON(
            {
                "../package.json": JSON.stringify({}),
            },
            __dirname,
        );
        vi.resetModules();

        const { getBuildConfig: getFreshBuildConfig } = await import("./build-config.js");

        expect(getFreshBuildConfig()).toEqual({
            appId: "com.seventwos.workspace.desktop",
            protocol: "seventwos-workspace",
            windowsCertSubjectName: undefined,
            themeServerUrl: undefined,
        });
    });

    it.each([
        ["com.seventwos.workspace.desktop", true],
        ["com.seventwos.workspace.desktop.qa", false],
        ["com.seventwos.workspace.desktop.preview", false],
    ])("allows legacy profile migration for %s: %s", (appId, expected) => {
        expect(allowsLegacyUserDataMigration(appId)).toBe(expected);
    });
});
