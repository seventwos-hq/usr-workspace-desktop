/*
Copyright 2026 hayaksi1

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { expect, describe, it, beforeEach, vi, type Mock } from "vitest";
import { nativeImage, type Session } from "electron";
import fs from "node:fs";
import * as streamPromises from "node:stream/promises";

import { saveImageToFile, writeNativeImage } from "./save-image.js";

vi.mock("electron", () => ({
    nativeImage: {
        createFromDataURL: vi.fn(),
    },
}));

vi.mock("node:fs", () => ({
    default: {
        createWriteStream: vi.fn(),
        promises: {
            writeFile: vi.fn(() => Promise.resolve()),
            rename: vi.fn(() => Promise.resolve()),
            unlink: vi.fn(() => Promise.resolve()),
        },
    },
}));

vi.mock("node:stream/promises", () => ({
    pipeline: vi.fn(() => Promise.resolve()),
}));

const createFromDataURL = vi.mocked(nativeImage.createFromDataURL);
const createWriteStream = vi.mocked(fs.createWriteStream);
const writeFile = vi.mocked(fs.promises.writeFile);
const rename = vi.mocked(fs.promises.rename);
const unlink = vi.mocked(fs.promises.unlink);
const pipeline = vi.mocked(streamPromises.pipeline);

/** A stub {@link NativeImage} exposing the encoder methods `writeNativeImage` selects between. */
function stubNativeImage(): { toPNG: Mock; toJPEG: Mock; toBitmap: Mock } {
    return {
        toPNG: vi.fn(() => Buffer.from("png")),
        toJPEG: vi.fn(() => Buffer.from("jpeg")),
        toBitmap: vi.fn(() => Buffer.from("bmp")),
    };
}

/** A fake Electron {@link Session} exposing only the `fetch` method used by `saveImageToFile`. */
function fakeSession(fetchImpl: Mock): Session {
    return { fetch: fetchImpl } as unknown as Session;
}

describe("save-image", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        createFromDataURL.mockReturnValue(stubNativeImage() as never);
        createWriteStream.mockReturnValue({} as never);
    });

    describe("saveImageToFile", () => {
        it("decodes a data: URL into a NativeImage and writes it without fetching", async () => {
            const session = fakeSession(vi.fn());
            const globalFetch = vi.spyOn(globalThis, "fetch");

            await saveImageToFile("data:image/png;base64,AAAA", "/tmp/out.png", session);

            expect(createFromDataURL).toHaveBeenCalledWith("data:image/png;base64,AAAA");
            expect(writeFile).toHaveBeenCalledTimes(1);
            expect(session.fetch).not.toHaveBeenCalled();
            expect(globalFetch).not.toHaveBeenCalled();
        });

        it("fetches http(s) URLs through the injected session and pipes the body to disk", async () => {
            const body = { kind: "stream" };
            const fetchImpl = vi.fn(() =>
                Promise.resolve({ ok: true, body, headers: new Headers({ "content-length": "123" }) }),
            );
            const session = fakeSession(fetchImpl);
            const writeStream = { kind: "writeStream" };
            createWriteStream.mockReturnValue(writeStream as never);
            const globalFetch = vi.spyOn(globalThis, "fetch");

            await saveImageToFile("https://hs.example/_matrix/media/v3/download/x/y", "/tmp/out.png", session);

            // Regression assertion (#32362): the injected session fetch is used so the media-auth
            // webRequest interceptors apply; the main-process global fetch must NOT be called.
            expect(fetchImpl).toHaveBeenCalledWith("https://hs.example/_matrix/media/v3/download/x/y");
            expect(globalFetch).not.toHaveBeenCalled();
            expect(createWriteStream).toHaveBeenCalledWith(expect.stringMatching(/^\/tmp\/\.out\.png\..*\.tmp$/));
            expect(pipeline).toHaveBeenCalledWith(body, expect.any(Object), writeStream);
            expect(rename).toHaveBeenCalledWith(expect.stringMatching(/^\/tmp\/\.out\.png\..*\.tmp$/), "/tmp/out.png");
        });

        it("removes a partial temporary file after a mid-write failure", async () => {
            const body = { kind: "stream" };
            const session = fakeSession(
                vi.fn(() => Promise.resolve({ ok: true, body, headers: new Headers({ "content-length": "123" }) })),
            );
            const writeError = new Error("disk full");
            pipeline.mockRejectedValueOnce(writeError);

            await expect(saveImageToFile("https://hs.example/image.png", "/tmp/out.png", session)).rejects.toThrow(
                writeError,
            );

            const tempPath = createWriteStream.mock.calls[0][0];
            expect(unlink).toHaveBeenCalledWith(tempPath);
            expect(rename).not.toHaveBeenCalled();
        });

        it("rejects absent, invalid, or oversized Content-Length headers", async () => {
            const body = { kind: "stream" };
            for (const headers of [
                new Headers(),
                new Headers({ "content-length": "not-a-number" }),
                new Headers({ "content-length": "-10" }),
                new Headers({ "content-length": String(20 * 1024 * 1024) }),
            ]) {
                const session = fakeSession(vi.fn(() => Promise.resolve({ ok: true, body, headers })));
                await expect(
                    saveImageToFile("https://hs.example/image.png", "/tmp/out.png", session),
                ).rejects.toThrow();
                expect(pipeline).not.toHaveBeenCalled();
            }
        });

        it("enforces the stream hard cap when received bytes exceed maxBytes", async () => {
            const { Readable } = await import("node:stream");
            const actualStreamPromises =
                await vi.importActual<typeof import("node:stream/promises")>("node:stream/promises");
            pipeline.mockImplementationOnce(actualStreamPromises.pipeline as never);
            const oversizedBody = Readable.from([Buffer.alloc(64), Buffer.alloc(64)]);
            const { Writable } = await import("node:stream");
            createWriteStream.mockReturnValue(
                new Writable({
                    write(_chunk, _enc, cb) {
                        cb();
                    },
                }) as never,
            );
            const session = fakeSession(
                vi.fn(() =>
                    Promise.resolve({
                        ok: true,
                        body: oversizedBody,
                        headers: new Headers({ "content-length": "32" }),
                    }),
                ),
            );

            await expect(saveImageToFile("https://hs.example/image.png", "/tmp/out.png", session, 100)).rejects.toThrow(
                "image stream exceeded maximum allowed size",
            );
            expect(unlink).toHaveBeenCalled();
            expect(rename).not.toHaveBeenCalled();
        });

        it("preserves a pre-existing destination when promoting the completed overwrite fails", async () => {
            const img = stubNativeImage();
            createFromDataURL.mockReturnValue(img as never);
            const renameError = new Error("overwrite denied");
            rename.mockRejectedValueOnce(renameError);

            await expect(
                saveImageToFile("data:image/png;base64,AAAA", "/tmp/existing.png", fakeSession(vi.fn())),
            ).rejects.toThrow(renameError);

            expect(writeFile).toHaveBeenCalledWith(
                expect.stringMatching(/^\/tmp\/\.existing\.png\..*\.tmp$/),
                img.toPNG(),
            );
            expect(rename).toHaveBeenCalledWith(
                expect.stringMatching(/^\/tmp\/\.existing\.png\..*\.tmp$/),
                "/tmp/existing.png",
            );
            expect(unlink).toHaveBeenCalledWith(rename.mock.calls[0][0]);
        });

        it("throws when the session fetch responds with a non-ok status", async () => {
            const fetchImpl = vi.fn(() => Promise.resolve({ ok: false, statusText: "Not Found" }));
            const session = fakeSession(fetchImpl);

            await expect(saveImageToFile("https://hs.example/image.png", "/tmp/out.png", session)).rejects.toThrow(
                "unexpected response Not Found",
            );
            expect(pipeline).not.toHaveBeenCalled();
        });

        it("throws when the session fetch responds without a body", async () => {
            const fetchImpl = vi.fn(() => Promise.resolve({ ok: true, body: null, statusText: "OK" }));
            const session = fakeSession(fetchImpl);

            await expect(saveImageToFile("https://hs.example/image.png", "/tmp/out.png", session)).rejects.toThrow(
                "unexpected response has no body OK",
            );
            expect(pipeline).not.toHaveBeenCalled();
        });
    });

    describe("writeNativeImage", () => {
        it("removes a partial native-image write", async () => {
            const img = stubNativeImage();
            const writeError = new Error("write interrupted");
            writeFile.mockRejectedValueOnce(writeError);

            await expect(writeNativeImage("/tmp/out.png", img as never)).rejects.toThrow(writeError);

            expect(unlink).toHaveBeenCalledWith(expect.stringMatching(/^\/tmp\/\.out\.png\..*\.tmp$/));
            expect(rename).not.toHaveBeenCalled();
        });

        it("encodes .jpg/.jpeg as JPEG", async () => {
            const img = stubNativeImage();
            await writeNativeImage("/tmp/out.jpg", img as never);
            expect(img.toJPEG).toHaveBeenCalledWith(100);
            expect(img.toPNG).not.toHaveBeenCalled();
            expect(img.toBitmap).not.toHaveBeenCalled();
        });

        it("encodes .bmp as a bitmap", async () => {
            const img = stubNativeImage();
            await writeNativeImage("/tmp/out.bmp", img as never);
            expect(img.toBitmap).toHaveBeenCalled();
            expect(img.toPNG).not.toHaveBeenCalled();
        });

        it("encodes unknown extensions as PNG", async () => {
            const img = stubNativeImage();
            await writeNativeImage("/tmp/out.weird", img as never);
            expect(img.toPNG).toHaveBeenCalled();
            expect(img.toJPEG).not.toHaveBeenCalled();
            expect(rename).toHaveBeenCalledWith(
                expect.stringMatching(/^\/tmp\/\.out\.weird\..*\.tmp$/),
                "/tmp/out.weird",
            );
        });
    });
});
