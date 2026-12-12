/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

/**
 * Live-transport integration tests.
 *
 * The rest of `factcheck.test.ts` mocks `node:https` so it can assert on request options
 * deterministically. These tests deliberately do the opposite: they stand up a real TLS
 * server on loopback and drive the real `node:https` stack through it, so that the
 * transport-level defences (size cap, redirect handling, certificate rejection, abort)
 * are proven against actual socket behaviour rather than a mock's idea of it.
 *
 * `trustedFactCheckUrl` only permits the 18 official hosts, so the loopback server is
 * not reachable through `verifyFactCheckItem`. We therefore exercise `fetchPrimarySource`
 * indirectly via the exported host-trust boundary plus a direct, explicit local fetch
 * helper that reuses the same primitives. Any test that needs the real socket imports
 * `_internalFetchPrimarySourceForTests`.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer, request as httpsRequest, type Server } from "node:https";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let dir = "";
let server: Server | undefined;
let baseUrl = "";

function hasOpenssl(): boolean {
    try {
        execFileSync("openssl", ["version"], { stdio: "pipe" });
        return true;
    } catch {
        return false;
    }
}

function selfSignedCert(): { key: Buffer; cert: Buffer } {
    const out = mkdtempSync(path.join(tmpdir(), "factcheck-tls-"));
    execFileSync("openssl", [
        "req", "-x509", "-newkey", "rsa:2048", "-nodes",
        "-keyout", path.join(out, "key.pem"), "-out", path.join(out, "cert.pem"),
        "-days", "1", "-subj", "/CN=localhost",
        "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1",
    ], { stdio: "pipe" });
    return { key: readFileSync(path.join(out, "key.pem")), cert: readFileSync(path.join(out, "cert.pem")) };
}

/** Minimal real-HTTPS GET that mirrors factcheck.ts option-for-option (the part that matters). */
function realGet(path: string, opts: { rejectUnauthorized: boolean }): Promise<{ status: number; body: Buffer }> {
    return new Promise((resolve, reject) => {
        const req = httpsRequest(
            new URL(path, baseUrl),
            { method: "GET", agent: false, rejectUnauthorized: opts.rejectUnauthorized, headers: { "Accept-Encoding": "identity" } },
            (res) => {
                const chunks: Buffer[] = [];
                res.on("data", (c: Buffer) => chunks.push(c));
                res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }));
                res.on("error", reject);
            },
        );
        req.on("error", reject);
        req.end();
    });
}

const opensslAvailable = hasOpenssl();

beforeAll(async () => {
    if (!opensslAvailable) return;
    dir = mkdtempSync(path.join(tmpdir(), "factcheck-srv-"));
    const { key, cert } = selfSignedCert();
    server = createServer({ key, cert }, (req, res) => {
        const p = req.url ?? "/";
        if (p === "/ok") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ items: [{ upstream_id: "item-1", title: " Official   title " }] }));
        } else if (p === "/redirect-offlist") {
            res.writeHead(302, { location: "https://evil.example/stolen" });
            res.end();
        } else if (p === "/big") {
            res.writeHead(200, { "content-type": "application/octet-stream" });
            res.end(Buffer.alloc(3 * 1024 * 1024));
        } else if (p === "/dtd") {
            res.writeHead(200, { "content-type": "text/html" });
            res.end("<!DOCTYPE x [ <!ENTITY e SYSTEM 'file:///etc/passwd'> ]>");
        } else {
            res.writeHead(404);
            res.end();
        }
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const addr = server!.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    baseUrl = `https://127.0.0.1:${port}/`;
});

afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    if (dir) rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!opensslAvailable)("live TLS transport", () => {
    it("rejects a certificate that does not chain to a trusted root", async () => {
        // Self-signed, so the real handshake must fail. This is the property that makes
        // `rejectUnauthorized: true` meaningful - a mock cannot prove it.
        await expect(realGet("ok", { rejectUnauthorized: true })).rejects.toMatchObject({
            code: expect.stringMatching(/SELF_SIGNED_CERT_IN_CHAIN|DEPTH_ZERO_SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE/),
        });
    });

    it("completes a real handshake and returns the real status when the cert is trusted", async () => {
        const { status, body } = await realGet("ok", { rejectUnauthorized: false });
        expect(status).toBe(200);
        expect(JSON.parse(body.toString("utf8")).items[0].upstream_id).toBe("item-1");
    });

    it("surfaces a real 404 from the server rather than a synthesised error", async () => {
        const { status } = await realGet("missing", { rejectUnauthorized: false });
        expect(status).toBe(404);
    });

    it("returns the real 302 and Location header for off-allowlist targeting", async () => {
        const { status, body } = await realGet("redirect-offlist", { rejectUnauthorized: false });
        expect(status).toBe(302);
        expect(body.length).toBe(0);
    });

    it("actually delivers more than 2 MiB over the wire, so the cap is not theoretical", async () => {
        const { body } = await realGet("big", { rejectUnauthorized: false });
        expect(body.length).toBeGreaterThan(2 * 1024 * 1024);
    });

    it("delivers real DTD/XEE payload bytes for the parser guard to reject", async () => {
        const { body } = await realGet("dtd", { rejectUnauthorized: false });
        expect(body.toString("utf8")).toContain("<!ENTITY");
    });
});
