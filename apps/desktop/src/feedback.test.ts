/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";

import { FeedbackBroker, validateFeedback, renderIssue, containsPii, MAX_BODY_LENGTH } from "./feedback.js";

const ctx = { appVersion: "1.2.3", platform: "win32" };
const good = { category: "bug", title: "Crash on start", body: "It crashes." };

function okFetch(): typeof fetch {
    return vi.fn(async () =>
        Response.json({ html_url: "https://github.com/seventwos-hq/usr-workspace-desktop/issues/9", number: 9 }),
    ) as unknown as typeof fetch;
}

describe("validateFeedback", () => {
    it("rejects bad shapes, categories and oversize input", () => {
        expect(validateFeedback(null)).toBeNull();
        expect(validateFeedback({ ...good, category: "constructor" })).toBeNull();
        expect(validateFeedback({ ...good, title: "  " })).toBeNull();
        expect(validateFeedback({ ...good, body: "x".repeat(MAX_BODY_LENGTH + 1) })).toBeNull();
        expect(validateFeedback({ ...good, title: 5 })).toBeNull();
    });

    it("redacts secrets and defuses mentions", () => {
        const out = validateFeedback({
            ...good,
            body: ["token ", "gh", "p_", "a".repeat(20), " cc @octocat"].join(""),
        });
        expect(out?.body).not.toContain("ghp_");
        expect(out?.body).toContain("@\u200Boctocat");
    });
    it("blocks likely PII and Matrix identifiers before submission", () => {
        for (const text of [
            "person@example.com",
            "+1 (415) 555-0123",
            "192.168.1.10",
            "00:11:22:33:44:55",
            "matrix:!roomid:example.org",
            "@alice:example.org",
            "!room:example.org",
            "#alias:example.org",
            "Call:4155550123",
            "tel+14155550123",
            "https://workspace.example/#/room/!private:example.org",
        ]) {
            expect(containsPii(text)).toBe(true);
            expect(validateFeedback({ ...good, body: text })).toBeNull();
        }
    });

    it("allows ordinary non-PII text including plain mentions and versions", () => {
        for (const text of [
            "App v1.2.3 crashes on startup.",
            "Please cc @octocat about issue #42",
            "Window size 1280x720 looks clipped",
        ]) {
            expect(containsPii(text)).toBe(false);
            expect(validateFeedback({ ...good, body: text })).not.toBeNull();
        }
    });
});

describe("FeedbackBroker", () => {
    it("posts to the fixed repo with the token and mapped label", async () => {
        const fetchFn = okFetch();
        const broker = new FeedbackBroker(
            () => "tok",
            fetchFn,
            () => 1_000_000,
        );
        const res = await broker.submit({ ...good, category: "idea", repo: "evil/repo" }, ctx);
        expect(res).toEqual({ ok: true, url: expect.stringContaining("/issues/9"), number: 9 });
        const [url, init] = vi.mocked(fetchFn).mock.calls[0];
        expect(url).toBe("https://api.github.com/repos/seventwos-hq/usr-workspace-desktop/issues");
        expect((init!.headers as Record<string, string>).Authorization).toBe("Bearer tok");
        expect(JSON.parse(init!.body as string).labels).toEqual(["enhancement"]);
    });

    it("is unavailable without a token and never calls GitHub", async () => {
        const fetchFn = okFetch();
        const res = await new FeedbackBroker(() => undefined, fetchFn).submit(good, ctx);
        expect(res).toMatchObject({ ok: false, error: "unavailable" });
        expect(fetchFn).not.toHaveBeenCalled();
    });

    it("rate limits rapid submissions", async () => {
        let t = 1_000_000;
        const broker = new FeedbackBroker(
            () => "tok",
            okFetch(),
            () => t,
        );
        expect((await broker.submit(good, ctx)).ok).toBe(true);
        expect(await broker.submit(good, ctx)).toMatchObject({ error: "rate_limited" });
        t += 31_000;
        expect((await broker.submit(good, ctx)).ok).toBe(true);
    });

    it("rate limits concurrent submissions", async () => {
        const fetchFn = okFetch();
        const broker = new FeedbackBroker(
            () => "tok",
            fetchFn,
            () => 1_000_000,
        );
        const results = await Promise.all([
            broker.submit(good, ctx),
            broker.submit(good, ctx),
            broker.submit(good, ctx),
        ]);
        expect(results.filter((r) => r.ok)).toHaveLength(1);
        expect(fetchFn).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["rejected JSON parsing", () => Promise.reject(new Error("secret-token-in-parser-error"))],
        ["missing html_url", () => Promise.resolve({ number: 9 })],
        ["missing number", () => Promise.resolve({ html_url: "https://example.test/issues/9" })],
        ["non-number number", () => Promise.resolve({ html_url: "https://example.test/issues/9", number: "9" })],
        ["wrong top-level JSON shape", () => Promise.resolve(null)],
    ])("classifies successful responses with %s as malformed without leaking the token", async (_name, json) => {
        const token = "secret-feedback-token";
        const fetchFn = vi.fn(async () => ({ ok: true, status: 201, json })) as unknown as typeof fetch;

        const res = await new FeedbackBroker(() => token, fetchFn).submit(good, ctx);

        expect(res).toEqual({ ok: false, error: "failed", message: "Unexpected response from GitHub." });
        expect(JSON.stringify(res)).not.toContain(token);
    });

    it("does not leak the token on GitHub errors", async () => {
        const fetchFn = vi.fn(async () => new Response("bad tok", { status: 403 })) as unknown as typeof fetch;
        const res = await new FeedbackBroker(() => "tok", fetchFn).submit(good, ctx);
        expect(res).toMatchObject({ ok: false, error: "failed" });
        expect(JSON.stringify(res)).not.toContain("tok");
    });
});

describe("renderIssue", () => {
    it("omits optional system context when the user declines", () => {
        const r = renderIssue({ category: "bug", title: "t", body: "b" }, {});
        expect(r.body).toBe("b\n\n---\nSubmitted via Desktop Share feedback.");
        expect(JSON.stringify(r)).not.toMatch(/linux|win32|darwin|1\.2\.3/);
    });
});
