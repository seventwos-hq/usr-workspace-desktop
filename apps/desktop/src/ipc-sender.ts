/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

export function isTrustedAppFrameUrl(url: string): boolean {
    try {
        const parsed = new URL(url);
        return (
            parsed.protocol === "vector:" &&
            parsed.host === "vector" &&
            (parsed.pathname === "/webapp/" || parsed.pathname.startsWith("/webapp/"))
        );
    } catch {
        return false;
    }
}

export function isTrustedAppSender(ev: {
    sender?: { isDestroyed?: () => boolean } | null;
    senderFrame?: { url?: string } | null;
}): boolean {
    if (!ev || !ev.sender || !global.mainWindow || ev.sender !== global.mainWindow.webContents) {
        return false;
    }
    if (typeof ev.sender.isDestroyed === "function" && ev.sender.isDestroyed()) {
        return false;
    }
    const frameUrl = ev.senderFrame?.url;
    return typeof frameUrl === "string" && isTrustedAppFrameUrl(frameUrl);
}
