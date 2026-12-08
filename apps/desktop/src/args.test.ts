/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { expect, describe, it, beforeEach, vi } from "vitest";
import { fs as memfs, vol } from "memfs";
import { app } from "electron";
import path from "node:path";

import { type Args, getArgs, getArgsForProtocolRegistration } from "./args.js";
import type ProtocolHandler from "./protocol.js";

const RELEASE_APP_ID = "com.seventwos.workspace.desktop";
const legacyProfilePath = (brand: "Element" | "Riot"): string => path.join(mockDefaultAppPaths("appData"), brand);
const mockDefaultAppPaths = (dirName: string): string => {
    if (dirName === "userData") return "/Users/name/Library/Application Support/Element";
    if (dirName === "appData") return "/Users/name/Library/Application Support";
    throw new Error("Not implemented");
};

vi.mock("node:fs", () => ({ default: memfs }));
vi.mock("electron", () => ({
    app: {
        getPath: vi.fn().mockImplementation((dirName) => {
            if (dirName === "userData") return "/Users/name/Library/Application Support/Element";
            if (dirName === "appData") return "/Users/name/Library/Application Support";
            throw new Error("Not implemented");
        }),
        getName: vi.fn().mockReturnValue("Element"),
        exit: vi.fn(),
    },
}));

beforeEach(() => {
    // Reset the state of the in-memory fs
    vol.reset();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.mocked(app.getPath).mockImplementation(mockDefaultAppPaths);
});

describe("getArgsForProtocolRegistration", () => {
    it("should return an empty array for default args", () => {
        expect(
            getArgsForProtocolRegistration({
                userDataPath: "/Users/name/Library/Application Support/Element",
                devtools: false,
                update: true,
                hidden: false,
                positional: [],
            }),
        ).toStrictEqual([]);
    });

    it("should preserve the selected profile after userData changes", () => {
        vi.mocked(app.getPath).mockReturnValue("/Users/name/Library/Application Support/Seventwos Workspace QA");

        expect(
            getArgsForProtocolRegistration({
                userDataPath: "/Users/name/Library/Application Support/Seventwos Workspace QA",
                devtools: false,
                update: true,
                hidden: false,
                positional: [],
            }),
        ).toStrictEqual(["--profile-dir", "/Users/name/Library/Application Support/Seventwos Workspace QA"]);
    });

    it("should handle standard args", () => {
        expect(
            getArgsForProtocolRegistration({
                userDataPath: "/Users/name/Library/Application Support/Custom",
                localConfigPath: "/root/config.json",
                devtools: true,
                update: false,
                hidden: false,
                positional: [],
            }),
        ).toStrictEqual([
            "--no-update",
            "--config",
            "/root/config.json",
            "--profile-dir",
            "/Users/name/Library/Application Support/Custom",
        ]);
    });

    it("should ignore hidden=true", () => {
        expect(
            getArgsForProtocolRegistration({
                userDataPath: "/Users/name/Library/Application Support/Element",
                devtools: false,
                update: true,
                hidden: true,
                positional: [],
            }),
        ).toStrictEqual([]);
    });

    it("should ignore positional args", () => {
        expect(
            getArgsForProtocolRegistration({
                userDataPath: "/Users/name/Library/Application Support/Element",
                devtools: false,
                update: true,
                hidden: false,
                positional: ["element://foobar"],
            }),
        ).toStrictEqual([]);
    });
});

describe("getArgs", () => {
    function run(...args: string[]): Args {
        vi.spyOn(process, "argv", "get").mockReturnValue(["/path/to/app", ...args]);
        const mockProtocolHandler = {
            getProfileFromDeeplink: vi.fn(),
        } as unknown as ProtocolHandler;
        return getArgs(mockProtocolHandler, RELEASE_APP_ID);
    }

    it("should handle '--help'", () => {
        const args = run("--help");
        expect(args).toEqual({
            userDataPath: "/Users/name/Library/Application Support/Element",
            devtools: false,
            update: true,
            hidden: false,
            positional: ["/path/to/app"],
        });
        expect(app.exit).toHaveBeenCalled();
    });

    it("should handle no command line args", () => {
        const args = run();
        expect(args).toEqual({
            userDataPath: "/Users/name/Library/Application Support/Element",
            devtools: false,
            update: true,
            hidden: false,
            positional: ["/path/to/app"],
        });
        expect(app.exit).not.toHaveBeenCalled();
    });

    it("should handle '--hidden'", () => {
        const args = run("--hidden");
        expect(args).toEqual({
            userDataPath: "/Users/name/Library/Application Support/Element",
            devtools: false,
            update: true,
            hidden: true,
            positional: ["/path/to/app"],
        });
    });

    it("should handle '--no-update'", () => {
        const args = run("--no-update");
        expect(args).toEqual({
            userDataPath: "/Users/name/Library/Application Support/Element",
            devtools: false,
            update: false,
            hidden: false,
            positional: ["/path/to/app"],
        });
    });

    describe("storageMode", () => {
        it("should handle valid '--storage-mode'", () => {
            const args = run("--storage-mode=force-plaintext");
            expect(args).toEqual({
                userDataPath: "/Users/name/Library/Application Support/Element",
                devtools: false,
                update: true,
                hidden: false,
                positional: ["/path/to/app"],
                storageMode: "force-plaintext",
            });
        });

        it("should ignore invalid '--storage-mode'", () => {
            const args = run("--storage-mode=magic");
            expect(args).toEqual({
                userDataPath: "/Users/name/Library/Application Support/Element",
                devtools: false,
                update: true,
                hidden: false,
                positional: ["/path/to/app"],
                storageMode: undefined,
            });
        });
    });

    describe("userDataPath", () => {
        it("should handle deeplinks", () => {
            vi.spyOn(process, "argv", "get").mockReturnValue([
                "/path/to/app",
                "protocol:/#state=foo:element-desktop-ssoid:XXYYZZ&code=bar",
            ]);
            const mockProtocolHandler = {
                getProfileFromDeeplink: vi.fn().mockReturnValue("/path/to/deeplinked-profile"),
            } as unknown as ProtocolHandler;
            const args = getArgs(mockProtocolHandler, RELEASE_APP_ID);

            expect(mockProtocolHandler.getProfileFromDeeplink).toHaveBeenCalledWith(process.argv);
            expect(args).toEqual({
                userDataPath: "/path/to/deeplinked-profile",
                devtools: false,
                update: true,
                hidden: false,
                positional: [...process.argv],
            });
        });

        it("should prefer deeplink over '--profile-dir' and '--profile'", () => {
            vi.spyOn(process, "argv", "get").mockReturnValue([
                "/path/to/app",
                "protocol:/#state=foo&code=bar",
                "--profile-dir",
                "/path/to/explicit-profile",
                "--profile",
                "work",
            ]);
            const mockProtocolHandler = {
                getProfileFromDeeplink: vi.fn().mockReturnValue("/path/to/deeplinked-profile"),
            } as unknown as ProtocolHandler;

            const args = getArgs(mockProtocolHandler, RELEASE_APP_ID);

            expect(args.userDataPath).toBe("/path/to/deeplinked-profile");
        });

        it.each([Object.constructor, ""])(
            "should ignore an invalid profile returned from a deeplink %#",
            (profilePath) => {
                vi.spyOn(process, "argv", "get").mockReturnValue(["/path/to/app", "protocol:/#state=constructor"]);
                const mockProtocolHandler = {
                    getProfileFromDeeplink: vi.fn().mockReturnValue(profilePath),
                } as unknown as ProtocolHandler;

                const args = getArgs(mockProtocolHandler, RELEASE_APP_ID);

                expect(args.userDataPath).toBe("/Users/name/Library/Application Support/Element");
            },
        );

        it("should prefer '--profile-dir' over '--profile'", () => {
            const args = run("--profile-dir", "/path/to/explicit-profile", "--profile", "work");

            expect(args.userDataPath).toBe("/path/to/explicit-profile");
        });
        it("should handle '--profile-dir'", () => {
            const args = run("--profile-dir", "/path/to/profile");
            expect(args).toEqual({
                userDataPath: "/path/to/profile",
                devtools: false,
                update: true,
                hidden: false,
                positional: ["/path/to/app"],
            });
        });

        it("should accept an explicit nonexistent '--profile-dir' unchanged", () => {
            const args = run("--profile-dir", "/path/to/nonexistent-profile");

            expect(memfs.existsSync("/path/to/nonexistent-profile")).toBe(false);
            expect(args.userDataPath).toBe("/path/to/nonexistent-profile");
        });

        it("should isolate an explicit QA profile for the release app ID", () => {
            vol.fromJSON({
                "/Users/name/Library/Application Support/Element/IndexedDB": "Production data.",
            });

            const args = run("--profile-dir", "/qa/isolated-profile");

            expect(args.userDataPath).toBe("/qa/isolated-profile");
        });

        it("should handle '--profile-dir' without appending '--profile'", () => {
            const args = run("--profile-dir", "/path/to/profile", "--profile", "work");

            expect(args.userDataPath).toBe("/path/to/profile");
            expect(args.userDataPath).not.toBe("/Users/name/Library/Application Support/Element-work");
        });

        it("should prefer '--profile-dir' over profile directory environment variables", () => {
            vi.spyOn(process, "env", "get").mockReturnValue({
                SEVENTWOS_WORKSPACE_PROFILE_DIR: "/mnt/new/profile",
                ELEMENT_PROFILE_DIR: "/mnt/legacy/profile",
            });

            const args = run("--profile-dir", "/path/to/profile", "--profile", "work");

            expect(args.userDataPath).toBe("/path/to/profile");
        });

        it("should prefer an SSO deeplink profile over '--profile-dir' and '--profile'", () => {
            vi.spyOn(process, "argv", "get").mockReturnValue([
                "/path/to/app",
                "--profile-dir",
                "/path/to/profile",
                "--profile",
                "work",
                "protocol:/#state=foo:element-desktop-ssoid:XXYYZZ&code=bar",
            ]);
            const mockProtocolHandler = {
                getProfileFromDeeplink: vi
                    .fn()
                    .mockReturnValueOnce("/path/to/sso-profile")
                    .mockReturnValueOnce(undefined),
            } as unknown as ProtocolHandler;

            const ssoArgs = getArgs(mockProtocolHandler, RELEASE_APP_ID);

            expect(mockProtocolHandler.getProfileFromDeeplink).toHaveBeenCalledWith([
                "/path/to/app",
                "protocol:/#state=foo:element-desktop-ssoid:XXYYZZ&code=bar",
            ]);
            expect(ssoArgs).toEqual({
                userDataPath: "/path/to/sso-profile",
                devtools: false,
                update: true,
                hidden: false,
                positional: ["/path/to/app", "protocol:/#state=foo:element-desktop-ssoid:XXYYZZ&code=bar"],
            });

            const explicitArgs = getArgs(mockProtocolHandler, RELEASE_APP_ID);

            expect(explicitArgs.userDataPath).toBe("/path/to/profile");
            expect(explicitArgs.userDataPath).not.toBe("/path/to/profile-work");
        });

        it("should handle '--profile'", () => {
            const args = run("--profile", "work");
            expect(args).toEqual({
                userDataPath: "/Users/name/Library/Application Support/Element-work",
                devtools: false,
                update: true,
                hidden: false,
                positional: ["/path/to/app"],
            });
        });

        it("should handle SEVENTWOS_WORKSPACE_PROFILE_DIR", () => {
            vi.spyOn(process, "env", "get").mockReturnValue({
                SEVENTWOS_WORKSPACE_PROFILE_DIR: "/mnt/foo/profile",
            });
            const args = run();
            expect(args).toEqual({
                userDataPath: "/mnt/foo/profile",
                devtools: false,
                update: true,
                hidden: false,
                positional: ["/path/to/app"],
            });
        });

        it("should handle legacy ELEMENT_PROFILE_DIR alias", () => {
            vi.spyOn(process, "env", "get").mockReturnValue({
                ELEMENT_PROFILE_DIR: "/mnt/foo/profile",
            });
            const args = run();
            expect(args).toEqual({
                userDataPath: "/mnt/foo/profile",
                devtools: false,
                update: true,
                hidden: false,
                positional: ["/path/to/app"],
            });
        });

        it("should prefer SEVENTWOS_WORKSPACE_PROFILE_DIR over legacy ELEMENT_PROFILE_DIR alias", () => {
            vi.spyOn(process, "env", "get").mockReturnValue({
                SEVENTWOS_WORKSPACE_PROFILE_DIR: "/mnt/foo/new-profile",
                ELEMENT_PROFILE_DIR: "/mnt/foo/old-profile",
            });
            const args = run();
            expect(args).toEqual({
                userDataPath: "/mnt/foo/new-profile",
                devtools: false,
                update: true,
                hidden: false,
                positional: ["/path/to/app"],
            });
        });

        it("should prefer deeplink over SEVENTWOS_WORKSPACE_PROFILE_DIR / ELEMENT_PROFILE_DIR", () => {
            vi.spyOn(process, "argv", "get").mockReturnValue(["/path/to/app", "protocol:/#state=foo&code=bar"]);
            vi.spyOn(process, "env", "get").mockReturnValue({
                ELEMENT_PROFILE_DIR: "/mnt/foo/profile",
            });
            const mockProtocolHandler = {
                getProfileFromDeeplink: vi.fn().mockReturnValue("/path/to/deeplinked-profile"),
            } as unknown as ProtocolHandler;
            const args = getArgs(mockProtocolHandler, RELEASE_APP_ID);

            expect(mockProtocolHandler.getProfileFromDeeplink).toHaveBeenCalledWith(process.argv);
            expect(args).toEqual({
                userDataPath: "/path/to/deeplinked-profile",
                devtools: false,
                update: true,
                hidden: false,
                positional: [...process.argv],
            });
        });

        it("should combine SEVENTWOS_WORKSPACE_PROFILE_DIR with '--profile'", () => {
            vi.spyOn(process, "env", "get").mockReturnValue({
                SEVENTWOS_WORKSPACE_PROFILE_DIR: "/mnt/foo/profile",
            });
            const args = run("--profile", "play");
            expect(args).toEqual({
                userDataPath: "/mnt/foo/profile-play",
                devtools: false,
                update: true,
                hidden: false,
                positional: ["/path/to/app"],
            });
        });

        it("should combine legacy ELEMENT_PROFILE_DIR alias with '--profile'", () => {
            vi.spyOn(process, "env", "get").mockReturnValue({
                ELEMENT_PROFILE_DIR: "/mnt/foo/profile",
            });
            const args = run("--profile", "play");
            expect(args).toEqual({
                userDataPath: "/mnt/foo/profile-play",
                devtools: false,
                update: true,
                hidden: false,
                positional: ["/path/to/app"],
            });
        });

        // This app has been rebranded twice over its history (Riot -> Element -> Seventwos Workspace).
        // Real installs from either earlier era may still have their profile data sitting under those
        // literal legacy directory names, so migration must keep working from both historical sources.
        it("should handle old Riot data dirs", () => {
            vol.fromJSON({
                "/Users/name/Library/Application Support/Riot/IndexedDB": "This is a real IDB. I promise.",
            });

            const args = run();
            expect(args).toEqual({
                userDataPath: legacyProfilePath("Riot"),
                devtools: false,
                update: true,
                hidden: false,
                positional: ["/path/to/app"],
            });
        });

        it.each(["com.seventwos.workspace.desktop.qa", "com.seventwos.workspace.desktop.preview"])(
            "should not reuse legacy data for non-release app ID %s",
            (appId) => {
                vol.fromJSON({
                    "/Users/name/Library/Application Support/Element/IndexedDB": "Production data.",
                });

                vi.spyOn(process, "argv", "get").mockReturnValue(["/path/to/app"]);
                const mockProtocolHandler = {
                    getProfileFromDeeplink: vi.fn(),
                } as unknown as ProtocolHandler;
                const args = getArgs(
                    mockProtocolHandler,
                    appId,
                    "/Users/name/Library/Application Support/Seventwos Workspace QA",
                );

                expect(args.userDataPath).toBe("/Users/name/Library/Application Support/Seventwos Workspace QA");
            },
        );

        it("should handle old Element data dirs", () => {
            vol.fromJSON({
                "/Users/name/Library/Application Support/Element/IndexedDB": "This is a real IDB. I promise.",
            });

            const args = run();
            expect(args).toEqual({
                userDataPath: "/Users/name/Library/Application Support/Element",
                devtools: false,
                update: true,
                hidden: false,
                positional: ["/path/to/app"],
            });
        });

        it("should prefer old Element data dir over even older Riot data dir", () => {
            vol.fromJSON({
                "/Users/name/Library/Application Support/Element/IndexedDB": "This is a real IDB. I promise.",
                "/Users/name/Library/Application Support/Riot/IndexedDB": "This is a real IDB. I promise.",
            });

            const args = run();
            expect(args).toEqual({
                userDataPath: "/Users/name/Library/Application Support/Element",
                devtools: false,
                update: true,
                hidden: false,
                positional: ["/path/to/app"],
            });
        });
    });

    describe("localConfigPath", () => {
        it("should combine runtime QA config with an isolated profile", () => {
            vol.fromJSON({
                "/Users/name/Library/Application Support/Element/IndexedDB": "Production data.",
            });

            const args = run("--config", "/qa/runtime-config.json", "--profile-dir", "/qa/isolated-profile");

            expect(args.localConfigPath).toBe("/qa/runtime-config.json");
            expect(args.userDataPath).toBe("/qa/isolated-profile");
        });

        it("should handle '--config'", () => {
            const args = run("--config", "/path/to/config.json");
            expect(args).toEqual({
                userDataPath: "/Users/name/Library/Application Support/Element",
                devtools: false,
                update: true,
                hidden: false,
                positional: ["/path/to/app"],
                localConfigPath: "/path/to/config.json",
            });
        });

        it("should handle SEVENTWOS_WORKSPACE_DESKTOP_CONFIG_JSON", () => {
            vi.spyOn(process, "env", "get").mockReturnValue({
                SEVENTWOS_WORKSPACE_DESKTOP_CONFIG_JSON: "/path/for/config.json",
            });
            const args = run();
            expect(args).toEqual({
                userDataPath: "/Users/name/Library/Application Support/Element",
                devtools: false,
                update: true,
                hidden: false,
                positional: ["/path/to/app"],
                localConfigPath: "/path/for/config.json",
            });
        });

        it("should handle legacy ELEMENT_DESKTOP_CONFIG_JSON alias", () => {
            vi.spyOn(process, "env", "get").mockReturnValue({
                ELEMENT_DESKTOP_CONFIG_JSON: "/path/for/config.json",
            });
            const args = run();
            expect(args).toEqual({
                userDataPath: "/Users/name/Library/Application Support/Element",
                devtools: false,
                update: true,
                hidden: false,
                positional: ["/path/to/app"],
                localConfigPath: "/path/for/config.json",
            });
        });

        it("should prefer SEVENTWOS_WORKSPACE_DESKTOP_CONFIG_JSON over legacy ELEMENT_DESKTOP_CONFIG_JSON alias", () => {
            vi.spyOn(process, "env", "get").mockReturnValue({
                SEVENTWOS_WORKSPACE_DESKTOP_CONFIG_JSON: "/path/for/new-config.json",
                ELEMENT_DESKTOP_CONFIG_JSON: "/path/for/old-config.json",
            });
            const args = run();
            expect(args).toEqual({
                userDataPath: "/Users/name/Library/Application Support/Element",
                devtools: false,
                update: true,
                hidden: false,
                positional: ["/path/to/app"],
                localConfigPath: "/path/for/new-config.json",
            });
        });

        it("should prefer arg over env", () => {
            vi.spyOn(process, "env", "get").mockReturnValue({
                ELEMENT_DESKTOP_CONFIG_JSON: "/path/for/config.json",
            });
            const args = run("--config", "/path/to/config.json");
            expect(args).toEqual({
                userDataPath: "/Users/name/Library/Application Support/Element",
                devtools: false,
                update: true,
                hidden: false,
                positional: ["/path/to/app"],
                localConfigPath: "/path/to/config.json",
            });
        });
    });
});
