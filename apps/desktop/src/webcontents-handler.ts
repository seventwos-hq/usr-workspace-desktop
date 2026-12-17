/*
Copyright 2021-2024 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import {
    clipboard,
    Menu,
    MenuItem,
    shell,
    dialog,
    ipcMain,
    type WebContents,
    type ContextMenuParams,
    type DownloadItem,
    type FileFilter,
    type MenuItemConstructorOptions,
    type IpcMainEvent,
    type Event,
} from "electron";
import path from "node:path";

import { _t } from "./language-helper.js";
import { saveImageToFile } from "./save-image.js";
import { getConfig } from "./config.js";
import { isLargeMedia, LARGE_MEDIA_CONFIRM_BYTES } from "./media-cache.js";
import { isTrustedAppSender } from "./ipc-sender.js";

const MAX_CONFIRMED_IMAGE_BYTES = 100 * 1024 * 1024;

const MAILTO_PREFIX = "mailto:";

const PERMITTED_URL_SCHEMES: string[] = ["http:", "https:", MAILTO_PREFIX];

/**
 * Work out the filters a save dialog should offer so that a file keeps its own extension.
 *
 * A dialog which only offers "All Files" lets someone replace "photo.jpg" with "photo" and end up
 * with a file the shell no longer knows how to open — the extension is simply gone. Naming the
 * file's own type first means the dialog puts the extension back, which is what a browser already
 * does for the same download.
 *
 * @param fileName - The name being suggested to the user, which may carry no extension at all.
 * @returns Filters to pass to a save dialog, or undefined when there is no extension to preserve.
 */
function saveDialogFilters(fileName: string): FileFilter[] | undefined {
    // extname() keeps the leading dot, and returns an empty string for a name which has none.
    const extension = path.extname(fileName).slice(1);
    if (!extension) return undefined;
    return [
        { name: _t("save_dialog|named_file_type", { extension: extension.toUpperCase() }), extensions: [extension] },
        { name: _t("save_dialog|all_files"), extensions: ["*"] },
    ];
}

function safeOpenURL(target: string): void {
    let parsedUrl: URL;
    try {
        parsedUrl = new URL(target);
    } catch {
        notifyUnableToOpenURL();
        return;
    }

    if (
        !PERMITTED_URL_SCHEMES.includes(parsedUrl.protocol) ||
        ((parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:") && !/^https?:\/\//i.test(target))
    ) {
        notifyUnableToOpenURL();
        return;
    }

    try {
        void Promise.resolve(shell.openExternal(parsedUrl.href)).catch(() => notifyUnableToOpenURL());
    } catch {
        notifyUnableToOpenURL();
    }
}

let urlNotificationPending = false;

function notifyUnableToOpenURL(): void {
    if (urlNotificationPending) return;

    urlNotificationPending = true;
    void Promise.resolve(
        dialog.showMessageBox({
            type: "warning",
            title: "Unable to open link",
            message: "The link could not be opened safely.",
        }),
    )
        .catch(() => undefined)
        .finally(() => {
            urlNotificationPending = false;
        });
}

function onWindowOrNavigate(ev: Event, target: string): void {
    // always prevent the default: if something goes wrong,
    // we don't want to end up opening it in the electron
    // app, as we could end up opening any sort of random
    // url in a window that has node scripting access.
    ev.preventDefault();
    safeOpenURL(target);
}

function onLinkContextMenu(ev: Event, params: ContextMenuParams, webContents: WebContents): void {
    let url = params.linkURL || params.srcURL;

    if (url.startsWith("vector://vector/webapp")) {
        // Avoid showing a context menu for app icons
        if (params.hasImageContents) return;
        const baseUrl = getConfig().web_base_url;
        // Rewrite URL so that it can be used outside the app
        url = baseUrl + url.substring(23);
    }

    const popupMenu = new Menu();
    // No point trying to open blob: URLs in an external browser: it ain't gonna work.
    if (!url.startsWith("blob:")) {
        popupMenu.append(
            new MenuItem({
                label: url,
                click(): void {
                    safeOpenURL(url);
                },
            }),
        );
    }

    if (params.hasImageContents) {
        popupMenu.append(
            new MenuItem({
                label: _t("right_click_menu|copy_image"),
                accelerator: "c",
                click(): void {
                    webContents.copyImageAt(params.x, params.y);
                },
            }),
        );
    }

    // No point offering to copy a blob: URL either
    if (!url.startsWith("blob:")) {
        // Special-case e-mail URLs to strip the `mailto:` like modern browsers do
        if (url.startsWith(MAILTO_PREFIX)) {
            popupMenu.append(
                new MenuItem({
                    label: _t("right_click_menu|copy_email"),
                    accelerator: "a",
                    click(): void {
                        void clipboard.writeText(url.substr(MAILTO_PREFIX.length));
                    },
                }),
            );
        } else {
            popupMenu.append(
                new MenuItem({
                    label: params.hasImageContents
                        ? _t("right_click_menu|copy_image_url")
                        : _t("right_click_menu|copy_link_url"),
                    accelerator: "a",
                    click(): void {
                        void clipboard.writeText(url);
                    },
                }),
            );
        }
    }

    // XXX: We cannot easily save a blob from the main process as
    // only the renderer can resolve them so don't give the user an option to.
    if (params.hasImageContents && !url.startsWith("blob:")) {
        popupMenu.append(
            new MenuItem({
                label: _t("right_click_menu|save_image_as"),
                accelerator: "s",
                async click(): Promise<void> {
                    const targetFileName = params.suggestedFilename || params.altText || "image.png";
                    const { filePath } = await dialog.showSaveDialog({
                        defaultPath: targetFileName,
                        filters: saveDialogFilters(targetFileName),
                    });

                    if (!filePath) return; // user cancelled dialog

                    try {
                        const preview = await webContents.session.fetch(url, { method: "HEAD" });
                        if (!preview.ok) {
                            throw new Error(`unexpected response ${preview.status} ${preview.statusText}`);
                        }
                        let maxBytes = LARGE_MEDIA_CONFIRM_BYTES;
                        if (isLargeMedia(preview.headers.get("content-length"))) {
                            const { response } = await dialog.showMessageBox({
                                type: "warning",
                                title: "Large media download",
                                message: "This image is larger than 10 MB. Download it now?",
                                buttons: ["Cancel", "Download"],
                                cancelId: 0,
                                defaultId: 0,
                            });
                            if (response !== 1) return;
                            maxBytes = MAX_CONFIRMED_IMAGE_BYTES;
                        }
                        await saveImageToFile(url, filePath, webContents.session, maxBytes);
                    } catch (err) {
                        console.error(err);
                        void dialog.showMessageBox({
                            type: "error",
                            title: _t("right_click_menu|save_image_as_error_title"),
                            message: _t("right_click_menu|save_image_as_error_description"),
                        });
                    }
                },
            }),
        );
    }

    // popup() requires an options object even for no options
    popupMenu.popup({});
    ev.preventDefault();
}

function cutCopyPasteSelectContextMenus(
    params: ContextMenuParams,
    webContents: WebContents,
): MenuItemConstructorOptions[] {
    const options: MenuItemConstructorOptions[] = [];

    if (params.misspelledWord) {
        params.dictionarySuggestions.forEach((word) => {
            options.push({
                label: word,
                click: () => {
                    webContents.replaceMisspelling(word);
                },
            });
        });
        options.push(
            {
                type: "separator",
            },
            {
                label: _t("right_click_menu|add_to_dictionary"),
                click: () => {
                    webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord);
                },
            },
            {
                type: "separator",
            },
        );
    }

    options.push(
        {
            role: "cut",
            label: _t("action|cut"),
            accelerator: "t",
            enabled: params.editFlags.canCut,
        },
        {
            role: "copy",
            label: _t("action|copy"),
            accelerator: "c",
            enabled: params.editFlags.canCopy,
        },
        {
            role: "paste",
            label: _t("action|paste"),
            accelerator: "p",
            enabled: params.editFlags.canPaste,
        },
        {
            role: "pasteAndMatchStyle",
            enabled: params.editFlags.canPaste,
        },
        {
            role: "selectAll",
            label: _t("action|select_all"),
            accelerator: "a",
            enabled: params.editFlags.canSelectAll,
        },
    );
    return options;
}

function onSelectedContextMenu(ev: Event, params: ContextMenuParams, webContents: WebContents): void {
    const items = cutCopyPasteSelectContextMenus(params, webContents);
    const popupMenu = Menu.buildFromTemplate(items);

    // popup() requires an options object even for no options
    popupMenu.popup({});
    ev.preventDefault();
}

function onEditableContextMenu(ev: Event, params: ContextMenuParams, webContents: WebContents): void {
    const items: MenuItemConstructorOptions[] = [
        { role: "undo" },
        { role: "redo", enabled: params.editFlags.canRedo },
        { type: "separator" },
        ...cutCopyPasteSelectContextMenus(params, webContents),
    ];

    const popupMenu = Menu.buildFromTemplate(items);

    // popup() requires an options object even for no options
    popupMenu.popup({});
    ev.preventDefault();
}

let userDownloadIndex = 0;
const userDownloadMap = new Map<number, string>(); // Map from id to path
ipcMain.on("userDownloadAction", async function (ev: IpcMainEvent, payload: unknown) {
    if (!isTrustedAppSender(ev)) {
        return;
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        return;
    }
    const { id, open = false } = payload as { id?: unknown; open?: unknown };
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 0 || typeof open !== "boolean") {
        return;
    }
    const downloadPath = userDownloadMap.get(id);
    if (!downloadPath) {
        return;
    }
    userDownloadMap.delete(id);
    if (open) {
        // openPath resolves to a non-empty error string on failure, an empty one on success.
        const error = await shell.openPath(downloadPath);
        if (error) {
            console.error(`Failed to open downloaded file ${downloadPath}: ${error}`);
            void dialog.showMessageBox({
                type: "error",
                title: _t("download|unable_to_open_title"),
                message: _t("download|unable_to_open_description"),
                detail: error,
            });
        }
    }
});

export default (webContents: WebContents): void => {
    webContents.setWindowOpenHandler((details) => {
        safeOpenURL(details.url);
        return { action: "deny" };
    });

    webContents.on("will-navigate", (ev: Event, target: string): void => {
        if (target.startsWith("vector://")) return;
        return onWindowOrNavigate(ev, target);
    });

    webContents.on("context-menu", function (ev: Event, params: ContextMenuParams): void {
        if (params.linkURL || params.srcURL) {
            onLinkContextMenu(ev, params, webContents);
        } else if (params.selectionText) {
            onSelectedContextMenu(ev, params, webContents);
        } else if (params.isEditable) {
            onEditableContextMenu(ev, params, webContents);
        }
    });

    webContents.session.on("will-download", (event: Event, item: DownloadItem): void => {
        // Electron only offers "All Files" unless it is told otherwise, so say what this download is
        // before it puts the save dialog up.
        const filters = saveDialogFilters(item.getFilename());
        if (filters) item.setSaveDialogOptions({ filters });
        if (isLargeMedia(item.getTotalBytes())) {
            item.cancel();
            void dialog.showMessageBox({
                type: "warning",
                title: "Large download blocked",
                message: "This download is larger than 10 MB. Use the sender's explicit download flow to confirm it.",
            });
            return;
        }

        let cancelledForSize = false;
        item.on?.("updated", () => {
            if (cancelledForSize) return;
            if (isLargeMedia(item.getReceivedBytes()) || isLargeMedia(item.getTotalBytes())) {
                cancelledForSize = true;
                item.cancel();
                void dialog.showMessageBox({
                    type: "warning",
                    title: "Large download blocked",
                    message:
                        "This download is larger than 10 MB. Use the sender's explicit download flow to confirm it.",
                });
            }
        });

        item.once("done", (event, state) => {
            if (state === "completed") {
                const savePath = item.getSavePath();
                const id = userDownloadIndex++;
                userDownloadMap.set(id, savePath);
                webContents.send("userDownloadCompleted", {
                    id,
                    name: path.basename(savePath),
                });
            }
        });
    });
};
