/*
Copyright 2026 hayaksi1

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { dialog, shell, type WebContents } from "electron";
import { LARGE_MEDIA_CONFIRM_BYTES } from "./media-cache.js";
import { saveImageToFile } from "./save-image.js";

// The `userDownloadAction` listener is registered at import time, so capture the callbacks that
// `ipcMain.on` receives in order to invoke the handler under test directly.
const { ipcHandlers, menus } = vi.hoisted(() => ({
    ipcHandlers: {} as Record<string, (...args: unknown[]) => unknown>,
    // Every context menu the handler builds, in construction order, so a test can click an entry.
    menus: [] as MenuStub[],
}));

interface MenuItemStub {
    label: string;
    click?: () => void | Promise<void>;
}

interface MenuStub {
    items: MenuItemStub[];
}

vi.mock("electron", () => ({
    clipboard: { writeText: vi.fn() },
    Menu: class {
        public readonly items: MenuItemStub[] = [];
        public constructor() {
            menus.push(this);
        }
        public append(item: MenuItemStub): void {
            this.items.push(item);
        }
        public popup(): void {}
    },
    MenuItem: class {
        public readonly label: string;
        public readonly click?: () => void | Promise<void>;
        public constructor(options: MenuItemStub) {
            this.label = options.label;
            this.click = options.click;
        }
    },
    shell: { openExternal: vi.fn(), openPath: vi.fn() },
    dialog: { showMessageBox: vi.fn(), showSaveDialog: vi.fn() },
    ipcMain: {
        on: vi.fn((channel: string, cb: (...args: unknown[]) => unknown) => {
            ipcHandlers[channel] = cb;
        }),
    },
}));
vi.mock("./language-helper.js", () => ({ _t: (key: string): string => key }));
vi.mock("./config.js", () => ({ getConfig: (): Record<string, never> => ({}) }));
vi.mock("./save-image.js", () => ({ saveImageToFile: vi.fn() }));

const registerWebContentsHandlers = (await import("./webcontents-handler.js")).default;

interface MockWebContents {
    setWindowOpenHandler: Mock;
    windowOpenHandler?: (details: { url: string }) => { action: string };
    on: Mock;
    send: Mock;
    copyImageAt: Mock;
    session: { on: Mock; fetch: Mock };
    handlers: Record<string, (...args: unknown[]) => void>;
    sessionHandlers: Record<string, (...args: unknown[]) => void>;
}

function makeWebContents(): MockWebContents {
    const handlers: Record<string, (...args: unknown[]) => void> = {};
    const sessionHandlers: Record<string, (...args: unknown[]) => void> = {};
    const wc: MockWebContents = {
        setWindowOpenHandler: vi.fn((handler: (details: { url: string }) => { action: string }) => {
            wc.windowOpenHandler = handler;
        }),
        windowOpenHandler: undefined as ((details: { url: string }) => { action: string }) | undefined,
        on: vi.fn((ev: string, cb: (...args: unknown[]) => void): void => {
            handlers[ev] = cb;
        }),
        send: vi.fn(),
        copyImageAt: vi.fn(),
        session: {
            on: vi.fn((ev: string, cb: (...args: unknown[]) => void): void => {
                sessionHandlers[ev] = cb;
            }),
            fetch: vi.fn().mockResolvedValue({
                ok: true,
                status: 200,
                statusText: "OK",
                headers: new Headers(),
            }),
        },
        handlers,
        sessionHandlers,
    };
    return wc;
}

interface MockDownloadItem {
    once: (ev: string, cb: (...args: unknown[]) => void) => void;
    getFilename: () => string;
    getSavePath: () => string;
    getTotalBytes: () => number;
    setSaveDialogOptions: Mock;
    cancel: Mock;
    doneHandlers: Record<string, (...args: unknown[]) => void>;
}

function makeDownloadItem(savePath: string, totalBytes = 0): MockDownloadItem {
    const doneHandlers: Record<string, (...args: unknown[]) => void> = {};
    return {
        once: (ev: string, cb: (...args: unknown[]) => void): void => {
            doneHandlers[ev] = cb;
        },
        getFilename: (): string => savePath.split("/").pop()!,
        getSavePath: (): string => savePath,
        getTotalBytes: (): number => totalBytes,
        setSaveDialogOptions: vi.fn(),
        cancel: vi.fn(),
        doneHandlers,
    };
}

/**
 * Drives the real will-download → done("completed") flow so the download is registered the way it is
 * in production, and returns the id the handler assigned to it.
 */
function completeDownload(wc: MockWebContents, savePath: string): number {
    const item = makeDownloadItem(savePath);
    wc.sessionHandlers["will-download"]({}, item);
    item.doneHandlers["done"]({}, "completed");
    const completed = wc.send.mock.calls.find((c) => c[0] === "userDownloadCompleted");
    return (completed![1] as { id: number }).id;
}

describe("external URL handling", () => {
    let wc: MockWebContents;

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(shell.openExternal).mockResolvedValue();
        vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 0, checkboxChecked: false });
        wc = makeWebContents();
        registerWebContentsHandlers(wc as unknown as WebContents);
    });

    it.each([
        "https://exa mple.org",
        "https:example.org",
        "data:text/html,<script>alert(1)</script>",
        "file:///tmp/file",
        "custom:payload",
    ])("rejects invalid or unsafe URL %s without calling the shell", (target) => {
        expect(() => wc.windowOpenHandler!({ url: target })).not.toThrow();

        expect(shell.openExternal).not.toHaveBeenCalled();
        expect(dialog.showMessageBox).toHaveBeenCalledOnce();
        const notification = vi.mocked(dialog.showMessageBox).mock.calls[0][0];
        expect(JSON.stringify(notification).length).toBeLessThanOrEqual(512);
        expect(JSON.stringify(notification)).not.toContain(target);
    });

    it.each(["https://example.org/path?query=value#fragment", "mailto:user@example.org"])(
        "opens permitted URL %s unchanged",
        (target) => {
            wc.windowOpenHandler!({ url: target });

            expect(shell.openExternal).toHaveBeenCalledOnce();
            expect(shell.openExternal).toHaveBeenCalledWith(target);
            expect(dialog.showMessageBox).not.toHaveBeenCalled();
        },
    );

    it("handles a shell rejection without throwing or surfacing an unhandled rejection", async () => {
        vi.mocked(shell.openExternal).mockRejectedValue(new Error("shell unavailable"));

        expect(() => wc.windowOpenHandler!({ url: "https://example.org" })).not.toThrow();
        await vi.waitFor(() => expect(dialog.showMessageBox).toHaveBeenCalledOnce());
    });
});

describe("userDownloadAction handler", () => {
    let wc: MockWebContents;
    let trustedEvent: { sender: MockWebContents; senderFrame: { url: string } };

    beforeEach(() => {
        vi.clearAllMocks();
        wc = makeWebContents();
        global.mainWindow = { webContents: wc } as never;
        trustedEvent = { sender: wc, senderFrame: { url: "vector://vector/webapp/" } };
        registerWebContentsHandlers(wc as unknown as WebContents);
    });

    it("opens the file when the user clicks Open on a known download", async () => {
        vi.mocked(shell.openPath).mockResolvedValue("");
        const id = completeDownload(wc, "/tmp/file.pdf");

        await ipcHandlers["userDownloadAction"](trustedEvent, { id, open: true });

        expect(shell.openPath).toHaveBeenCalledWith("/tmp/file.pdf");
        expect(dialog.showMessageBox).not.toHaveBeenCalled();
    });

    it("shows the underlying error when the open fails, rather than failing silently", async () => {
        vi.mocked(shell.openPath).mockResolvedValue("LSOpenURLsWithRole failed");
        const id = completeDownload(wc, "/tmp/file.pdf");

        await ipcHandlers["userDownloadAction"](trustedEvent, { id, open: true });

        expect(shell.openPath).toHaveBeenCalledWith("/tmp/file.pdf");
        expect(dialog.showMessageBox).toHaveBeenCalledWith(
            expect.objectContaining({ type: "error", detail: "LSOpenURLsWithRole failed" }),
        );
    });

    it("does not open anything on a plain dismiss", async () => {
        const id = completeDownload(wc, "/tmp/file.pdf");

        await ipcHandlers["userDownloadAction"](trustedEvent, { id, open: false });

        expect(shell.openPath).not.toHaveBeenCalled();
    });

    it("removes the entry so a repeated open is a no-op", async () => {
        vi.mocked(shell.openPath).mockResolvedValue("");
        const id = completeDownload(wc, "/tmp/file.pdf");

        await ipcHandlers["userDownloadAction"](trustedEvent, { id, open: true });
        vi.mocked(shell.openPath).mockClear();
        await ipcHandlers["userDownloadAction"](trustedEvent, { id, open: true });

        expect(shell.openPath).not.toHaveBeenCalled();
    });

    it("rejects a spoofed sender or frame without calling shell.openPath", async () => {
        const id = completeDownload(wc, "/tmp/file.pdf");
        const spoofedSender = makeWebContents();

        await ipcHandlers["userDownloadAction"](
            { sender: spoofedSender, senderFrame: { url: "vector://vector/webapp/" } },
            { id, open: true },
        );
        await ipcHandlers["userDownloadAction"](
            { sender: wc, senderFrame: { url: "https://evil.example/" } },
            { id, open: true },
        );

        expect(shell.openPath).not.toHaveBeenCalled();
    });

    it("rejects invalid download id or payload types without calling shell.openPath", async () => {
        const id = completeDownload(wc, "/tmp/file.pdf");

        await ipcHandlers["userDownloadAction"](trustedEvent, null);
        await ipcHandlers["userDownloadAction"](trustedEvent, { id: "0", open: true });
        await ipcHandlers["userDownloadAction"](trustedEvent, { id: -1, open: true });
        await ipcHandlers["userDownloadAction"](trustedEvent, { id: 999999, open: true });
        await ipcHandlers["userDownloadAction"](trustedEvent, { id, open: "yes" });

        expect(shell.openPath).not.toHaveBeenCalled();
    });
});

describe("external URL handling", () => {
    let wc: MockWebContents;
    let openWindow: (details: { url: string }) => { action: string };

    beforeEach(() => {
        vi.clearAllMocks();
        wc = makeWebContents();
        vi.mocked(wc.setWindowOpenHandler).mockImplementation((handler) => {
            openWindow = handler;
        });
        registerWebContentsHandlers(wc as unknown as WebContents);
        vi.mocked(shell.openExternal).mockResolvedValue();
    });

    it.each(["not a URL", "http://[", "file:///tmp/report.pdf", "data:text/html,unsafe", "matrix://room/123"])(
        "fails closed for unsupported or malformed target %s",
        (target) => {
            expect(openWindow({ url: target })).toEqual({ action: "deny" });
            expect(shell.openExternal).not.toHaveBeenCalled();
        },
    );

    it.each([
        ["https://example.org/path", "https://example.org/path"],
        ["http://example.org/", "http://example.org/"],
        ["mailto:user@example.org", "mailto:user@example.org"],
    ])("opens approved external target %s", (target, normalized) => {
        expect(openWindow({ url: target })).toEqual({ action: "deny" });
        expect(shell.openExternal).toHaveBeenCalledWith(normalized);
    });

    it("prevents rejected navigation even when opening externally is denied by the shell", async () => {
        const preventDefault = vi.fn();
        vi.mocked(shell.openExternal).mockRejectedValue(new Error("no external handler"));

        expect(() => wc.handlers["will-navigate"]({ preventDefault }, "https://example.org")).not.toThrow();
        await Promise.resolve();

        expect(preventDefault).toHaveBeenCalledOnce();
        expect(shell.openExternal).toHaveBeenCalledWith("https://example.org/");
    });
});

describe("save dialog filters", () => {
    let wc: MockWebContents;

    beforeEach(() => {
        vi.clearAllMocks();
        menus.length = 0;
        wc = makeWebContents();
        registerWebContentsHandlers(wc as unknown as WebContents);
    });

    it("names a download's own file type, so renaming it does not strip the extension", () => {
        const item = makeDownloadItem("/tmp/photo.jpg");

        wc.sessionHandlers["will-download"]({}, item);

        expect(item.setSaveDialogOptions).toHaveBeenCalledWith({
            filters: [expect.objectContaining({ extensions: ["jpg"] }), expect.objectContaining({ extensions: ["*"] })],
        });
    });

    it("leaves the dialog alone for a download which has no extension to preserve", () => {
        const item = makeDownloadItem("/tmp/archive");

        wc.sessionHandlers["will-download"]({}, item);

        expect(item.setSaveDialogOptions).not.toHaveBeenCalled();
    });

    it("names the file type when saving an image from the context menu too", async () => {
        vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: "/tmp/renamed.jpg" });

        wc.handlers["context-menu"](
            { preventDefault: vi.fn() },
            { srcURL: "https://example.org/photo.jpg", hasImageContents: true, suggestedFilename: "photo.jpg" },
        );
        const saveAs = menus[0].items.find((item) => item.label === "right_click_menu|save_image_as");
        await saveAs!.click!();

        expect(dialog.showSaveDialog).toHaveBeenCalledWith(
            expect.objectContaining({
                defaultPath: "photo.jpg",
                filters: [
                    expect.objectContaining({ extensions: ["jpg"] }),
                    expect.objectContaining({ extensions: ["*"] }),
                ],
            }),
        );
    });

    it("aborts image download when HEAD preview is not ok", async () => {
        vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: "/tmp/photo.jpg" });
        wc.session.fetch.mockResolvedValue({
            ok: false,
            status: 403,
            statusText: "Forbidden",
            headers: new Headers({ "content-length": String(LARGE_MEDIA_CONFIRM_BYTES + 1) }),
        });

        wc.handlers["context-menu"](
            { preventDefault: vi.fn() },
            { srcURL: "https://example.org/photo.jpg", hasImageContents: true, suggestedFilename: "photo.jpg" },
        );
        const saveAs = menus[0].items.find((item) => item.label === "right_click_menu|save_image_as");
        await saveAs!.click!();

        expect(dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
        expect(saveImageToFile).not.toHaveBeenCalled();
    });

    it("passes an explicit larger maxBytes after user confirms >10MB image download", async () => {
        vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: "/tmp/large.jpg" });
        wc.session.fetch.mockResolvedValue({
            ok: true,
            status: 200,
            statusText: "OK",
            headers: new Headers({ "content-length": String(LARGE_MEDIA_CONFIRM_BYTES + 1024) }),
        });
        vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 1, checkboxChecked: false });

        wc.handlers["context-menu"](
            { preventDefault: vi.fn() },
            { srcURL: "https://example.org/large.jpg", hasImageContents: true, suggestedFilename: "large.jpg" },
        );
        const saveAs = menus[0].items.find((item) => item.label === "right_click_menu|save_image_as");
        await saveAs!.click!();

        expect(dialog.showMessageBox).toHaveBeenCalledOnce();
        expect(saveImageToFile).toHaveBeenCalledWith(
            "https://example.org/large.jpg",
            "/tmp/large.jpg",
            wc.session,
            expect.any(Number),
        );
        const passedMaxBytes = vi.mocked(saveImageToFile).mock.calls[0][3]!;
        expect(passedMaxBytes).toBeGreaterThan(LARGE_MEDIA_CONFIRM_BYTES);
    });

    it("does not download >10MB image if user cancels confirmation", async () => {
        vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: "/tmp/large.jpg" });
        wc.session.fetch.mockResolvedValue({
            ok: true,
            status: 200,
            statusText: "OK",
            headers: new Headers({ "content-length": String(LARGE_MEDIA_CONFIRM_BYTES + 1024) }),
        });
        vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 0, checkboxChecked: false });

        wc.handlers["context-menu"](
            { preventDefault: vi.fn() },
            { srcURL: "https://example.org/large.jpg", hasImageContents: true, suggestedFilename: "large.jpg" },
        );
        const saveAs = menus[0].items.find((item) => item.label === "right_click_menu|save_image_as");
        await saveAs!.click!();

        expect(dialog.showMessageBox).toHaveBeenCalledOnce();
        expect(saveImageToFile).not.toHaveBeenCalled();
    });
});
