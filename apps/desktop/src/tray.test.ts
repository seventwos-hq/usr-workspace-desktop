/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { beforeEach, describe, expect, it, vi } from "vitest";
import { Tray, nativeImage } from "electron";
import pngToIco from "png-to-ico";
import { writeFile } from "node:fs/promises";

import { getConfig } from "./config.js";

const webContentsOn = vi.fn();
vi.stubGlobal("mainWindow", { webContents: { on: webContentsOn }, setIcon: vi.fn() });

vi.mock("electron", () => ({
    Tray: vi.fn(
        class {
            public setToolTip = vi.fn();
            public setContextMenu = vi.fn();
            public setImage = vi.fn();
            public on = vi.fn();
        },
    ),
    Menu: { buildFromTemplate: vi.fn() },
    nativeImage: { createFromPath: vi.fn(), createFromDataURL: vi.fn() },
    app: { isPackaged: true, getPath: vi.fn().mockReturnValue("/tmp") },
}));
vi.mock("node:fs/promises", () => ({ writeFile: vi.fn() }));
vi.mock("png-to-ico", () => ({ default: vi.fn() }));
vi.mock("./icon.js");
vi.mock("./config.js");
vi.mock("./build-config.js", () => ({ getBuildConfig: vi.fn().mockReturnValue({}) }));
vi.mock("./language-helper.js", () => ({ _t: vi.fn((key) => key) }));

describe("create", () => {
    let create: typeof import("./tray.js").create;
    let faviconListener: (event: unknown, favicons: string[]) => Promise<void>;
    const pngImage = { toPNG: vi.fn().mockReturnValue(Buffer.from("png")) };

    beforeEach(async () => {
        vi.resetModules();
        vi.clearAllMocks();
        vi.spyOn(process, "platform", "get").mockReturnValue("win32");
        vi.mocked(getConfig).mockReturnValue({ brand: "ChatApp", help_url: "HELP_URL", web_base_url: "WEB_BASE_URL" });
        vi.mocked(nativeImage.createFromDataURL).mockReturnValue(pngImage as never);
        vi.mocked(nativeImage.createFromPath).mockReturnValue({ isEmpty: vi.fn().mockReturnValue(false) } as never);
        vi.mocked(pngToIco).mockResolvedValue(Buffer.from("ico"));
        vi.mocked(writeFile).mockResolvedValue(undefined);
        ({ create } = await import("./tray.js"));
        await create();
        faviconListener = webContentsOn.mock.calls.find(([event]) => event === "page-favicon-updated")?.[1];
    });

    it("should use config.brand", () => {
        const tray = vi.mocked(Tray).mock.instances[0];
        expect(tray.setToolTip).toHaveBeenCalledWith("ChatApp");
    });

    it.each([
        ["conversion", () => vi.mocked(pngToIco).mockRejectedValue(new Error("conversion failure"))],
        ["write", () => vi.mocked(pngToIco).mockResolvedValue(Buffer.from("ico"))],
        [
            "native image load",
            () => {
                vi.mocked(nativeImage.createFromPath).mockImplementationOnce(() => {
                    throw new Error("native image failure");
                });
            },
        ],
        [
            "native image validation",
            () =>
                vi.mocked(nativeImage.createFromPath).mockReturnValueOnce({
                    isEmpty: vi.fn().mockReturnValue(true),
                } as never),
        ],
    ])("keeps the PNG usable when Windows ICO %s fails", async (stage, fail) => {
        const tray = vi.mocked(Tray).mock.instances[0];
        const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
        fail();
        if (stage === "write") vi.mocked(writeFile).mockRejectedValue(new Error("write failure"));

        await faviconListener(undefined, ["data:image/png;base64,png"]);

        expect(tray.setImage).toHaveBeenCalledWith(pngImage);
        expect(error).toHaveBeenCalledTimes(1);
        expect(error.mock.calls[0]).toHaveLength(2);
        expect(String(error.mock.calls[0][1]).length).toBeLessThanOrEqual(200);
    });

    it("does not convert favicons outside Windows", async () => {
        vi.restoreAllMocks();
        vi.spyOn(process, "platform", "get").mockReturnValue("linux");
        const tray = vi.mocked(Tray).mock.instances[0];

        await faviconListener(undefined, ["data:image/png;base64,png"]);

        expect(pngToIco).not.toHaveBeenCalled();
        expect(writeFile).not.toHaveBeenCalled();
        expect(tray.setImage).toHaveBeenCalledWith(pngImage);
    });
});
