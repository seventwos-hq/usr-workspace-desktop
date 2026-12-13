/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    ALLOWED_FACTCHECK_HOSTS,
    getAllowedFactCheckHosts,
    htmlToText,
    rawExcerptSha256,
    trustedFactCheckUrl,
    verifyFactCheckItem,
} from "./factcheck.js";

const { mockRequest } = vi.hoisted(() => ({ mockRequest: vi.fn() }));
vi.mock("node:https", () => ({ request: mockRequest }));

const url = "https://www.sec.gov/item/1";
const good = {
    upstream_id: "item-1",
    canonical_url: url,
    canonical_title: "Official title",
    raw_excerpt_sha256: rawExcerptSha256("Official excerpt"),
};
const source = JSON.stringify({
    items: [
        { upstream_id: "item-1", canonical_url: url, title: " Official   title ", raw_excerpt: " Official\n excerpt " },
    ],
});

interface Reply {
    status: number;
    body?: string | Buffer;
    headers?: Record<string, string>;
}
const replies: Reply[] = [];
let requestOptions: Record<string, unknown>[] = [];

function responseFor(reply: Reply): EventEmitter & {
    statusCode: number;
    headers: Record<string, string>;
    resume: () => void;
    destroy: (error: Error) => void;
} {
    const response = new EventEmitter() as EventEmitter & {
        statusCode: number;
        headers: Record<string, string>;
        resume: () => void;
        destroy: (error: Error) => void;
    };
    response.statusCode = reply.status;
    response.headers = reply.headers ?? {};
    response.resume = vi.fn();
    response.destroy = (error) => response.emit("error", error);
    if (reply.status < 300 || reply.status >= 400) {
        queueMicrotask(() => {
            if (reply.body !== undefined) response.emit("data", reply.body);
            response.emit("end");
        });
    }
    return response;
}

beforeEach(() => {
    replies.length = 0;
    requestOptions = [];
    mockRequest.mockImplementation(
        (_url: URL, options: Record<string, unknown>, callback: (response: ReturnType<typeof responseFor>) => void) => {
            requestOptions.push(options);
            const req = new EventEmitter() as EventEmitter & { end: () => void };
            req.end = () => {
                const reply = replies.shift();
                if (reply) queueMicrotask(() => callback(responseFor(reply)));
                const signal = options.signal as AbortSignal;
                signal?.addEventListener("abort", () => req.emit("error", signal.reason), { once: true });
            };
            return req;
        },
    );
});
afterEach(() => {
    vi.useRealTimers();
});

describe("fact-check trust anchors", () => {
    it("freezes the exact host list and exposes no override", () => {
        expect(ALLOWED_FACTCHECK_HOSTS).toHaveLength(18);
        expect(Object.isFrozen(ALLOWED_FACTCHECK_HOSTS)).toBe(true);
        expect(getAllowedFactCheckHosts()).toBe(ALLOWED_FACTCHECK_HOSTS);
        expect(() => {
            (ALLOWED_FACTCHECK_HOSTS as string[]).push("evil.example");
        }).toThrow(TypeError);
        expect(ALLOWED_FACTCHECK_HOSTS).not.toContain("evil.example");
    });

    it.each(["http://www.sec.gov/item", "https://evil.example/item", "https://www.sec.gov.evil.example/item"])(
        "rejects %s",
        (value) => {
            expect(trustedFactCheckUrl(value)).toBeNull();
        },
    );

    it.each([
        "127.0.0.1",
        "10.0.0.1",
        "172.16.0.1",
        "192.168.1.1",
        "169.254.169.254",
        "0.0.0.0",
        "224.0.0.1",
        "0x7f.1",
        "2130706433",
        "::1",
        "fc00::1",
        "fe80::1",
    ])("blocks IP literal %s", (host) => {
        expect(trustedFactCheckUrl(`https://${host}/item`)).toBeNull();
    });
});

describe("fact-check retrieval", () => {
    it("verifies a locally recomputed title and excerpt hash", async () => {
        replies.push({ status: 200, body: source });
        await expect(verifyFactCheckItem(good)).resolves.toMatchObject({
            verdict: "VERIFIED_LOCAL",
            canonical_title: "Official title",
        });
        expect(requestOptions[0]).toMatchObject({
            rejectUnauthorized: true,
            method: "GET",
            headers: { "User-Agent": "Seventwos-Desktop-FactCheck/1.0 (+https://seventwos.com)" },
        });
    });

    it("returns MISMATCH when authoritative content changed", async () => {
        replies.push({ status: 200, body: source });
        await expect(verifyFactCheckItem({ ...good, canonical_title: "Old title" })).resolves.toMatchObject({
            verdict: "MISMATCH",
        });
    });

    it("returns UNTRUSTED_DOMAIN without network access", async () => {
        await expect(
            verifyFactCheckItem({ ...good, canonical_url: "https://evil.example/item" }),
        ).resolves.toMatchObject({ verdict: "UNTRUSTED_DOMAIN" });
        expect(mockRequest).not.toHaveBeenCalled();
    });

    it("returns UNREACHABLE_LOCALLY for request failures and missing records", async () => {
        replies.push({ status: 503 }, { status: 200, body: JSON.stringify({ items: [] }) });
        await expect(verifyFactCheckItem(good)).resolves.toMatchObject({ verdict: "UNREACHABLE_LOCALLY" });
        await expect(verifyFactCheckItem(good)).resolves.toMatchObject({ verdict: "UNREACHABLE_LOCALLY" });
    });

    it("validates every redirect and blocks off-list destinations", async () => {
        replies.push({ status: 302, headers: { location: "https://evil.example/stolen" } });
        await expect(verifyFactCheckItem(good)).resolves.toMatchObject({ verdict: "UNREACHABLE_LOCALLY" });
        expect(mockRequest).toHaveBeenCalledTimes(1);
    });

    it("allows three redirect hops and blocks a fourth", async () => {
        for (let i = 0; i < 4; i++) replies.push({ status: 302, headers: { location: `/hop/${i}` } });
        await expect(verifyFactCheckItem(good)).resolves.toMatchObject({ verdict: "UNREACHABLE_LOCALLY" });
        expect(mockRequest).toHaveBeenCalledTimes(4);
    });

    it("aborts responses larger than 2 MiB", async () => {
        replies.push({ status: 200, body: Buffer.alloc(2 * 1024 * 1024 + 1) });
        await expect(verifyFactCheckItem(good)).resolves.toMatchObject({ verdict: "UNREACHABLE_LOCALLY" });
    });

    it("enforces the 15 second total timeout", async () => {
        vi.useFakeTimers();
        const pending = verifyFactCheckItem(good);
        await vi.advanceTimersByTimeAsync(15_000);
        await expect(pending).resolves.toMatchObject({ verdict: "UNREACHABLE_LOCALLY" });
    });

    it.each(["<!DOCTYPE foo [ <!ENTITY xxe SYSTEM 'file:///etc/passwd'> ]>", "<!ENTITY xxe 'bad'>"])(
        "rejects DTD %s",
        async (body) => {
            replies.push({ status: 200, body });
            await expect(verifyFactCheckItem(good)).resolves.toMatchObject({ verdict: "UNREACHABLE_LOCALLY" });
        },
    );
});

describe("fact-check html text extraction", () => {
    it("ends comments at --> even when they contain an unbalanced bracket", () => {
        expect(htmlToText("<!-- see [1 -->rest", { collapse: true })).toBe("rest");
    });

    it("collapses whitespace and strips tags", () => {
        expect(htmlToText("<p>Hello <b>world</b></p>", { collapse: true })).toBe("Hello world");
    });

    it("does not end a tag at > inside a double-quoted attribute", () => {
        expect(htmlToText('<a title="a > b" href="/x">hello</a>', { collapse: true })).toBe("hello");
    });

    it("does not end a tag at > inside a single-quoted attribute", () => {
        expect(htmlToText("<a title='x > y'>hi</a>", { collapse: true })).toBe("hi");
    });

    it("still strips ordinary tags", () => {
        expect(htmlToText("<b>x</b>", { collapse: true })).toBe("x");
    });

    it("decodes named and numeric entities exactly once", () => {
        expect(htmlToText("A &amp; B &lt; C &#x41; &#66; &quot;q&quot; &apos;a&apos;", { collapse: true })).toBe(
            "A & B < C A B \"q\" 'a'",
        );
    });

    it("does not re-interpret encoded markup as a live tag", () => {
        // The double-unescape class: `&amp;lt;script&amp;gt;` must decode exactly ONCE, yielding
        // the still-escaped text `&lt;script&gt;`. A second, naive pass would turn that into a
        // live `<script>`; a single pass leaves it inert and no raw `<script` tag is emitted.
        const text = htmlToText("&amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt;", { collapse: true });
        expect(text).toBe("&lt;script&gt;alert(1)&lt;/script&gt;");
        expect(text).not.toMatch(/<\s*script\b/i);
    });

    it("drops script and style bodies (lowercase close tags)", () => {
        expect(htmlToText("a<script>steal()</script>b", { collapse: true })).toBe("a b");
        expect(htmlToText("a<style>.x{}</style>b", { collapse: true })).toBe("a b");
    });

    it("closes raw-text bodies case-insensitively and keeps the trailing text", () => {
        // A naive exact-match `</script>` check would discard `tail` after an uppercase close tag.
        expect(htmlToText("a<script>bad()</SCRIPT>b", { collapse: true })).toBe("a b");
        expect(htmlToText("a<STYLE>.x{}</Style>b", { collapse: true })).toBe("a b");
    });

    it("closes raw-text bodies with whitespace or attributes before the close angle", () => {
        // `</script >` and `</script foo>` are valid close tags; the following text must survive.
        expect(htmlToText("keep<script>x</script >tail", { collapse: true })).toBe("keep tail");
    });

    it("does NOT treat script-prefixed tags as raw-text elements", () => {
        // `<scripture>` / `<stylesheet>` are ordinary (stripped) tags, not raw-text bodies.
        expect(htmlToText("<scripture>a</scripture>b", { collapse: true })).toBe("a b");
        expect(htmlToText("<stylesheet>x</stylesheet>y", { collapse: true })).toBe("x y");
    });

    it("handles a nested <scr<script>ipt> payload without re-emitting markup", () => {
        // `<scr<script>ipt>` — `<scr` is an ordinary tag (stripped to its first `>`), then the
        // real `<script>` opens raw-text mode and its body up to `</script>` is dropped. The hard
        // invariant: no live markup tag is emitted into the returned text.
        const nested = htmlToText("<scr<script>alert(1)</script>ipt>tail", { collapse: true });
        expect(nested).not.toMatch(/<\s*(?:script|style|iframe|object|embed)\b/i);
        expect(nested).toContain("tail");
    });

    it("strips markup declarations and doctypes", () => {
        // Declarations (doctype / comments / processing instructions) are removed entirely, not
        // emitted as text — this matches legacy behaviour so excerpt hashes are unchanged.
        expect(htmlToText("x<!DOCTYPE html>y", { collapse: true })).toBe("x y");
        expect(htmlToText("x<!-- comment -->y", { collapse: true })).toBe("x y");
        expect(htmlToText("x<?php echo 1;?>y", { collapse: true })).toBe("x y");
    });

    it("strips a doctype with an internal subset without leaking the subset", () => {
        const text = htmlToText("a<!DOCTYPE html [ <!ENTITY x 'y'> ]>b", { collapse: true });
        expect(text).toBe("a b");
        expect(text).not.toMatch(/ENTITY/i);
    });

    it("never re-opens tag state from a declaration", () => {
        const text = htmlToText("x<!DOCTYPE html>&lt;/html&gt;y", { collapse: true });
        expect(text).not.toMatch(/<[a-z]/i);
    });
});
