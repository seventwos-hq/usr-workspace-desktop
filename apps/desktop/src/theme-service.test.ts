/* Copyright 2026 Seventwos SPDX-License-Identifier: AGPL-3.0-only */
import { type KeyObject, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { parseTheme, parseEnvelope, contrastRatio, STOCK_THEME, type ThemeV1 } from "./theme-schema.js";
import { SeventwosThemeService, THEME_KEY_ID, THEME_PUBLIC_KEY_DER } from "./theme-service.js";

const theme = parseTheme(STOCK_THEME);
const dirs: string[] = [];
afterEach(async () => Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))));

function stream(text: string): ReadableStream<Uint8Array> {
    const bytes = Buffer.from(text);
    return new ReadableStream({
        start(controller) {
            controller.enqueue(bytes);
            controller.close();
        },
    });
}

function response(text: string, init: ResponseInit = {}): Response {
    return new Response(stream(text), {
        ...init,
        headers: { "content-length": String(Buffer.byteLength(text)), ...init.headers },
    });
}

async function service(
    fetch = vi.fn<typeof globalThis.fetch>(),
    publicKeyDer?: string,
    userDataPath?: string,
): Promise<SeventwosThemeService> {
    userDataPath ??= await mkdtemp(path.join(tmpdir(), "theme-test-"));
    dirs.push(userDataPath);
    return new SeventwosThemeService({
        userDataPath,
        serverUrl: "https://themes.example.test/v1",
        fetch,
        timeoutMs: 20,
        publicKeyDer,
    });
}

function signedEnvelope(keyPair: ReturnType<typeof generateKeyPairSync>, payload: unknown): string {
    const bytes = Buffer.from(JSON.stringify(payload));
    return JSON.stringify({
        keyId: THEME_KEY_ID,
        payloadBytes: bytes.toString("base64"),
        signature: sign(null, bytes, keyPair.privateKey as KeyObject).toString("base64"),
    });
}

function validTheme(): ThemeV1 {
    return parseTheme({ ...STOCK_THEME, name: "Verified" });
}

function ownKeyEnvelope(): string {
    const pair = generateKeyPairSync("ed25519");
    return signedEnvelope(pair, validTheme());
}

describe("theme schema", () => {
    it("applies built-in dataviz defaults", () => expect(theme.dataviz).toEqual(STOCK_THEME.dataviz));
    it("rejects required keys inherited from the prototype", () => {
        const inherited = Object.assign(Object.create({ schemaVersion: 1 }), { ...theme });
        delete inherited.schemaVersion;
        expect(() => parseTheme(inherited)).toThrow("Invalid theme shape");
    });
    it("requires exact envelope shape and valid base64", () => {
        expect(() => parseEnvelope({ keyId: "x", payloadBytes: "!!!", signature: "AAAA" })).toThrow();
        expect(() => parseEnvelope({ keyId: "x", payloadBytes: "e30=", signature: "AAAA", extra: true })).toThrow();
    });
    it("accepts only bounded explicit SVG icon slot records", () => {
        const icons = {
            brand: { viewBox: [0, 0, 24, 24], paths: [{ d: "M2 2h20v20H2z", fillRule: "nonzero" }] },
            search: { viewBox: [0, 0, 24, 24], paths: [{ d: "M3 3l18 18" }] },
        };
        expect(() => parseTheme({ ...theme, icons })).not.toThrow();
        expect(() => parseTheme({ ...theme, icons: STOCK_THEME.icons })).not.toThrow();
        expect(Object.keys(STOCK_THEME.icons)).toEqual([
            "brand",
            "search",
            "compose",
            "send",
            "notifications",
            "settings",
            "space",
            "room",
        ]);
        expect(() => parseTheme({ ...theme, icons: { ...icons, extra: icons.brand } })).toThrow();
        expect(() => parseTheme({ ...theme, icons: { brand: { ...icons.brand, viewBox: [0, 0, 0, 0] } } })).toThrow();
        expect(() =>
            parseTheme({
                ...theme,
                icons: { brand: { ...icons.brand, paths: [{ ...icons.brand.paths[0], href: "https://x.test/a" }] } },
            }),
        ).toThrow();
        expect(() =>
            parseTheme({ ...theme, icons: { brand: { ...icons.brand, paths: [{ d: "url(#paint)" }] } } }),
        ).toThrow();
        expect(() =>
            parseTheme({ ...theme, icons: { brand: { ...icons.brand, paths: Array(33).fill(icons.brand.paths[0]) } } }),
        ).toThrow();
    });
    it("rejects active content, security colours, unbounded fonts and invalid icons", () => {
        expect(() => parseTheme({ ...theme, name: "<script>x</script>" })).toThrow();
        expect(() => parseTheme({ ...theme, name: "Theme: alpha" })).toThrow();
        expect(() => parseTheme({ ...theme, name: "Theme_1.0 - Night" })).not.toThrow();
        expect(() => parseTheme({ ...theme, colours: { ...theme.colours, danger: "#000000" } })).toThrow();
        expect(() => parseTheme({ ...theme, colours: { ...theme.colours, dangerText: "#000000" } })).toThrow();
        expect(() => parseTheme({ ...theme, colours: { ...theme.colours, customAccent: "#000000" } })).toThrow();
        expect(() => parseTheme({ ...theme, colours: { ...theme.colours, constructor: "#000000" } })).toThrow();
        expect(() => parseTheme({ ...theme, icons: { constructor: "app" } })).toThrow();
        expect(() => parseTheme({ ...theme, fonts: { body: "Arial", heading: "Inter" } })).toThrow();
        expect(() => parseTheme({ ...theme, icons: { app: "javascript" } })).toThrow();
    });
    it("enforces text and CVD-distinct series contrast", () => {
        expect(contrastRatio("#FFFFFF", "#111827")).toBeGreaterThanOrEqual(4.5);
        expect(() => parseTheme({ ...theme, colours: { ...theme.colours, text: "#FFFFFF" } })).toThrow();
        expect(() =>
            parseTheme({ ...theme, dataviz: { series: ["#2457A6", "#2457A6", "#6D28D9", "#047857"] } }),
        ).toThrow();
    });
});

describe("signed theme service", () => {
    it("pins the expected pure Ed25519 public key", () => {
        expect(Buffer.from(THEME_PUBLIC_KEY_DER, "base64")).toHaveLength(44);
    });
    it("verifies bytes before parsing JSON", async () => {
        const subject = await service();
        expect(() => subject.verifyEnvelopeText(ownKeyEnvelope())).toThrow("Invalid theme signature");
        const invalid = JSON.stringify({
            keyId: THEME_KEY_ID,
            payloadBytes: Buffer.from("not json").toString("base64"),
            signature: Buffer.alloc(64).toString("base64"),
        });
        expect(() => subject.verifyEnvelopeText(invalid)).toThrow("Invalid theme signature");
    });
    it.each([undefined, "", "   \t"])(
        "rejects a missing or blank login key without refresh or cache work",
        async (sessionKey) => {
            const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error("offline"));
            const directory = await mkdtemp(path.join(tmpdir(), "theme-cache-"));
            const cachePath = path.join(directory, "verified-theme-v1.json");
            await import("node:fs/promises").then(({ writeFile }) => writeFile(cachePath, "cached"));
            const subject = await service(fetch, undefined, directory);

            await subject.login(sessionKey);

            expect(fetch).not.toHaveBeenCalled();
            expect(await readFile(cachePath, "utf8")).toBe("cached");
            expect(await subject.getVerifiedTheme()).toEqual(STOCK_THEME);
        },
    );
    it("fetches after login with no redirects and uses stock on invalid network data", async () => {
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response("bad"));
        const subject = await service(fetch);
        expect(await subject.getVerifiedTheme()).toEqual(STOCK_THEME);
        expect(fetch).not.toHaveBeenCalled();
        await subject.login("token-a");
        expect(fetch).toHaveBeenCalledWith(
            expect.any(URL),
            expect.objectContaining({ redirect: "error", credentials: "omit" }),
        );
        expect(await subject.getVerifiedTheme()).toEqual(STOCK_THEME);
    });
    it("accepts a trusted signature and atomically reloads it from cache", async () => {
        const pair = generateKeyPairSync("ed25519");
        const publicKeyDer = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64");
        const envelope = signedEnvelope(pair, validTheme());
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response(envelope));
        const directory = await mkdtemp(path.join(tmpdir(), "theme-cache-"));
        const subject = await service(fetch, publicKeyDer, directory);
        await subject.login("token-a");
        expect(await subject.getVerifiedTheme()).toEqual(validTheme());
        const cachePath = path.join(directory, "verified-theme-v1.json");
        expect(await readFile(cachePath, "utf8")).toBe(envelope);
        fetch.mockRejectedValue(new Error("offline"));
        const reloaded = await service(fetch, publicKeyDer, directory);
        await reloaded.login("token-a");
        expect(await reloaded.getVerifiedTheme()).toEqual(validTheme());
    });
    it("falls back to stock for a tampered cache", async () => {
        const pair = generateKeyPairSync("ed25519");
        const publicKeyDer = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64");
        const directory = await mkdtemp(path.join(tmpdir(), "theme-cache-"));
        const subject = await service(
            vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error("offline")),
            publicKeyDer,
            directory,
        );
        const cachePath = path.join(directory, "verified-theme-v1.json");
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response(signedEnvelope(pair, validTheme())));
        const writer = await service(fetch, publicKeyDer, directory);
        await writer.login("token-a");
        const envelope = JSON.parse(await readFile(cachePath, "utf8"));
        envelope.payloadBytes = Buffer.from(JSON.stringify({ ...validTheme(), name: "Tampered" })).toString("base64");
        await import("node:fs/promises").then(({ writeFile }) => writeFile(cachePath, JSON.stringify(envelope)));
        await subject.login("token-a");
        expect(await subject.getVerifiedTheme()).toEqual(STOCK_THEME);
    });
    it("removes a real cache file on logout", async () => {
        const pair = generateKeyPairSync("ed25519");
        const publicKeyDer = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64");
        const envelope = signedEnvelope(pair, validTheme());
        const directory = await mkdtemp(path.join(tmpdir(), "theme-cache-"));
        const subject = await service(
            vi.fn<typeof globalThis.fetch>().mockResolvedValue(response(envelope)),
            publicKeyDer,
            directory,
        );
        const cachePath = path.join(directory, "verified-theme-v1.json");
        await subject.login("token-a");
        expect(await readFile(cachePath, "utf8")).toBe(envelope);
        await subject.logout();
        expect(await readFile(cachePath).catch(() => null)).toBeNull();
        expect(await subject.getVerifiedTheme()).toEqual(STOCK_THEME);
    });
    it("does not publish or cache an in-flight login after logout", async () => {
        const pair = generateKeyPairSync("ed25519");
        const publicKeyDer = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64");
        let resolveFetch!: (value: Response) => void;
        const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(
            (_url, init) =>
                new Promise<Response>((resolve, reject) => {
                    resolveFetch = resolve;
                    init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
                        once: true,
                    });
                }),
        );
        const directory = await mkdtemp(path.join(tmpdir(), "theme-cache-"));
        const subject = await service(fetch, publicKeyDer, directory);
        const cachePath = path.join(directory, "verified-theme-v1.json");
        const login = subject.login("token-a");
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
        await subject.logout();
        if (resolveFetch) resolveFetch(response(signedEnvelope(pair, validTheme())));
        await login;
        expect(await readFile(cachePath).catch(() => null)).toBeNull();
        expect(await subject.getVerifiedTheme()).toEqual(STOCK_THEME);
    });
    it("waits for an in-flight load before deleting cache on logout", async () => {
        const pair = generateKeyPairSync("ed25519");
        const publicKeyDer = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64");
        let finishBody!: () => void;
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
            new Response(
                new ReadableStream<Uint8Array>({
                    start(controller) {
                        finishBody = () => {
                            controller.enqueue(Buffer.from(signedEnvelope(pair, validTheme())));
                            controller.close();
                        };
                    },
                }),
            ),
        );
        const directory = await mkdtemp(path.join(tmpdir(), "theme-cache-"));
        const subject = await service(fetch, publicKeyDer, directory);
        const login = subject.login("token-a");
        await vi.waitFor(() => expect(finishBody).toBeTypeOf("function"));
        const logout = subject.logout();
        let loggedOut = false;
        void logout.then(() => (loggedOut = true));
        await Promise.resolve();
        expect(loggedOut).toBe(false);
        finishBody();
        await Promise.all([login, logout]);
        expect(await readFile(path.join(directory, "verified-theme-v1.json")).catch(() => null)).toBeNull();
        expect(await subject.getVerifiedTheme()).toEqual(STOCK_THEME);
    });
    it("reuses an active login rather than refreshing on repeated token events", async () => {
        const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error("offline"));
        const subject = await service(fetch);

        await subject.login("token-a");
        await subject.login("token-a");
        await subject.getVerifiedTheme();

        expect(fetch).toHaveBeenCalledOnce();
    });
    it("refreshes on re-login and clears the previous user theme on switch", async () => {
        const pair = generateKeyPairSync("ed25519");
        const publicKeyDer = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64");
        const fetch = vi
            .fn<typeof globalThis.fetch>()
            .mockImplementation(async () => response(signedEnvelope(pair, validTheme())));
        const subject = await service(fetch, publicKeyDer);

        await subject.login("token-a");
        expect(await subject.getVerifiedTheme()).toEqual(validTheme());
        await subject.login("token-a");

        const switched = subject.login("token-b");
        expect(await subject.getVerifiedTheme()).toEqual(STOCK_THEME);
        await switched;

        expect(fetch).toHaveBeenCalledTimes(2);
        expect(await subject.getVerifiedTheme()).toEqual(validTheme());
    });
    it("waits for an old user refresh before deleting cache on switch", async () => {
        const pair = generateKeyPairSync("ed25519");
        const publicKeyDer = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64");
        let finishBody!: () => void;
        const fetch = vi
            .fn<typeof globalThis.fetch>()
            .mockResolvedValueOnce(
                new Response(
                    new ReadableStream<Uint8Array>({
                        start(controller) {
                            finishBody = () => {
                                controller.enqueue(Buffer.from(signedEnvelope(pair, validTheme())));
                                controller.close();
                            };
                        },
                    }),
                ),
            )
            .mockRejectedValueOnce(new Error("offline"));
        const directory = await mkdtemp(path.join(tmpdir(), "theme-switch-"));
        const subject = await service(fetch, publicKeyDer, directory);
        const firstLogin = subject.login("token-a");
        await vi.waitFor(() => expect(finishBody).toBeTypeOf("function"));
        const switched = subject.login("token-b");
        let switchedDone = false;
        void switched.then(() => (switchedDone = true));
        await Promise.resolve();
        expect(switchedDone).toBe(false);
        finishBody();
        await Promise.all([firstLogin, switched]);
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(await readFile(path.join(directory, "verified-theme-v1.json")).catch(() => null)).toBeNull();
    });
    it("does not resurrect a session after logout during a user switch", async () => {
        const pair = generateKeyPairSync("ed25519");
        const publicKeyDer = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64");
        const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response(signedEnvelope(pair, validTheme())));
        const subject = await service(fetch, publicKeyDer);
        await subject.login("token-a");
        const pending = subject.login("token-b");
        await subject.logout();
        await pending;
        expect(fetch).toHaveBeenCalledOnce();
        expect(await subject.getVerifiedTheme()).toEqual(STOCK_THEME);
    });
    it("warns when network and cache theme loads fail", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const subject = await service(vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error("offline")));

        await subject.login("token-a");

        expect(warn).toHaveBeenCalledTimes(2);
        warn.mockRestore();
    });
    it("rejects oversized and cross-origin responses", async () => {
        const fetch = vi
            .fn<typeof globalThis.fetch>()
            .mockResolvedValue(response("x", { headers: { "content-length": "999999" } }));
        const subject = await service(fetch);
        await subject.login("token-a");
        expect(await subject.getVerifiedTheme()).toEqual(STOCK_THEME);
        fetch.mockResolvedValue(new Response("x", { status: 302, headers: { location: "https://other.test/" } }));
        await subject.login("token-a");
        expect(await subject.getVerifiedTheme()).toEqual(STOCK_THEME);
    });
});
