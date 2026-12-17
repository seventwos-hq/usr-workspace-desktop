/*
Copyright 2026 hayaksi1

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { nativeImage, type NativeImage, type Session } from "electron";
import fs from "node:fs";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { randomUUID } from "node:crypto";

import { LARGE_MEDIA_CONFIRM_BYTES } from "./media-cache.js";

/**
 * Writes an Electron {@link NativeImage} to disk, encoding it based on the target file extension.
 * Falls back to PNG for unknown extensions.
 */
export async function writeNativeImage(filePath: string, img: NativeImage): Promise<void> {
    const tempPath = temporaryPath(filePath);
    try {
        switch (filePath.split(".").pop()?.toLowerCase()) {
            case "jpg":
            case "jpeg":
                await fs.promises.writeFile(tempPath, img.toJPEG(100));
                break;
            case "bmp":
                await fs.promises.writeFile(tempPath, img.toBitmap());
                break;
            case "png":
            default:
                await fs.promises.writeFile(tempPath, img.toPNG());
        }
        await replaceFile(tempPath, filePath);
    } catch (error) {
        await removeTemporaryFile(tempPath);
        throw error;
    }
}

/** Generates a unique sibling path so the completed write can be promoted atomically. */
function temporaryPath(filePath: string): string {
    return path.join(path.dirname(filePath), `.${path.basename(filePath)}.${randomUUID()}.tmp`);
}

/** Replaces the destination after a completed write, deleting the temp file on rename failure. */
async function replaceFile(tempPath: string, filePath: string): Promise<void> {
    await fs.promises.rename(tempPath, filePath);
}

/** Best-effort cleanup must not hide the write/rename error that caused it. */
async function removeTemporaryFile(tempPath: string): Promise<void> {
    try {
        await fs.promises.unlink(tempPath);
    } catch {
        // Preserve the original failure even if best-effort cleanup also fails.
    }
}

/**
 * Saves an image to a file on disk.
 *
 * `data:` URLs are decoded directly into a {@link NativeImage}. Network (`http(s):`) URLs are
 * fetched through the supplied Electron {@link Session} rather than Node's global `fetch`, so that
 * the session's `webRequest` interceptors apply — in particular the authenticated-media handlers in
 * `media-auth.ts` which rewrite the download URL and attach the `Authorization` header. Using the
 * main-process global `fetch` bypasses those interceptors and fails with 401/404 on modern Synapse
 * (authenticated media, MSC3916). See https://github.com/element-hq/element-web/issues/32362.
 *
 * @param url - the `data:` or `http(s):` URL of the image to save
 * @param filePath - the destination path on disk
 * @param session - the Electron session whose `webRequest` interceptors should apply to the fetch
 */
export async function saveImageToFile(
    url: string,
    filePath: string,
    session: Session,
    maxBytes: number = LARGE_MEDIA_CONFIRM_BYTES,
): Promise<void> {
    if (url.startsWith("data:")) {
        await writeNativeImage(filePath, nativeImage.createFromDataURL(url));
    } else {
        const resp = await session.fetch(url);
        if (!resp.ok) throw new Error(`unexpected response ${resp.statusText}`);
        if (!resp.body) throw new Error(`unexpected response has no body ${resp.statusText}`);
        const contentLengthHeader = resp.headers?.get?.("content-length");
        if (typeof contentLengthHeader !== "string" || !/^\d+$/.test(contentLengthHeader.trim())) {
            throw new Error("missing or invalid Content-Length");
        }
        const declaredLength = Number(contentLengthHeader.trim());
        if (!Number.isSafeInteger(declaredLength) || declaredLength < 0 || declaredLength > maxBytes) {
            throw new Error(`image exceeds maximum allowed size (${declaredLength} > ${maxBytes})`);
        }
        const tempPath = temporaryPath(filePath);
        try {
            let receivedBytes = 0;
            const limiter = new Transform({
                transform(chunk: Buffer, _encoding, callback) {
                    receivedBytes += chunk.byteLength;
                    if (receivedBytes > maxBytes) {
                        callback(new Error(`image stream exceeded maximum allowed size (${maxBytes})`));
                        return;
                    }
                    callback(null, chunk);
                },
            });
            await pipeline(resp.body, limiter, fs.createWriteStream(tempPath));
            await replaceFile(tempPath, filePath);
        } catch (error) {
            await removeTemporaryFile(tempPath);
            throw error;
        }
    }
}
