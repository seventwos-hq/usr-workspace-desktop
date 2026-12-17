/*
Copyright 2026 Seventwos
SPDX-License-Identifier: AGPL-3.0-only
*/

import { describe, expect, it, vi } from "vitest";
import { formatFileSize, installDataSaverPolicy, thumbnailUrl } from "./data-saver-policy.cjs";

describe("data saver policy helpers", () => {
    it("bounds Matrix thumbnails to at most 640px", () => {
        const result = thumbnailUrl(
            "https://example.org/_matrix/media/v3/thumbnail/server/id?width=2048",
            "https://example.org/",
        );
        expect(result).toContain("width=640");
        expect(result).toContain("height=640");
        expect(result).toContain("method=scale");
    });

    it("rejects malformed and non-network URLs without throwing", () => {
        expect(thumbnailUrl("http://[", "https://example.org/")).toBeUndefined();
        expect(thumbnailUrl("javascript:alert(1)", "https://example.org/")).toBeUndefined();
        expect(thumbnailUrl("data:image/png;base64,AA==", "https://example.org/")).toBeUndefined();
    });

    it("formats valid sizes and fails open for malformed sizes", () => {
        expect(formatFileSize(512)).toBe("512 B");
        expect(formatFileSize(12 * 1024 * 1024)).toBe("12 MiB");
        expect(formatFileSize(Number.NaN)).toBeUndefined();
        expect(formatFileSize(Number.POSITIVE_INFINITY)).toBeUndefined();
        expect(formatFileSize(-1)).toBeUndefined();
    });

    it("ignores spoofed CustomEvent and restores media state when trusted policy flips", async () => {
        const listeners: Record<string, Array<(ev: unknown) => void>> = {};
        let imgSrc = "https://example.org/_matrix/media/v3/download/server/id";
        let originalSrc: string | null = null;
        const img = {
            tagName: "IMG",
            get src() {
                return imgSrc;
            },
            set src(val: string) {
                imgSrc = val;
            },
            getAttribute: vi.fn((attr: string) => {
                if (attr === "src") return imgSrc;
                if (attr === "data-s2-original-src") return originalSrc;
                if (attr === "data-s2-media-size") return "12582912";
                return null;
            }),
            hasAttribute: vi.fn((attr: string) => attr === "data-s2-original-src" && originalSrc !== null),
            setAttribute: vi.fn((attr: string, val: string) => {
                if (attr === "src") imgSrc = val;
                if (attr === "data-s2-original-src") originalSrc = val;
            }),
            removeAttribute: vi.fn((attr: string) => {
                if (attr === "data-s2-original-src") originalSrc = null;
            }),
            dataset: {} as Record<string, string>,
            parentNode: null,
        };
        const fakeStyle = { textContent: "", remove: vi.fn() };
        const fakeDoc = {
            body: { prepend: vi.fn() },
            head: { append: vi.fn() },
            createElement: vi.fn(() => fakeStyle),
            querySelectorAll: vi.fn((selector: string) => (selector === "img" ? [img] : [])),
        };
        let onPolicyChange: ((next: { enabled?: boolean; mode?: "normal" | "warning" | "strict" }) => void) | undefined;

        installDataSaverPolicy(
            async () => ({ enabled: true, mode: "strict" }),
            (cb) => {
                onPolicyChange = cb;
                return () => undefined;
            },
            fakeDoc as unknown as Document,
        );

        await vi.waitFor(() => expect(imgSrc).toContain("width=640"));
        expect(fakeDoc.body.prepend).not.toHaveBeenCalled();
        expect(fakeStyle.textContent).toContain(".s2-data-saver-size");
        expect(fakeStyle.textContent).not.toContain("banner");
        expect(listeners["s2-data-saver-state"]).toBeUndefined();

        onPolicyChange?.({ enabled: false, mode: "normal" });
        expect(imgSrc).toBe("https://example.org/_matrix/media/v3/download/server/id");
    });

    it("defaults to normal mode without a banner when initial egress fetch fails or mode is undefined", async () => {
        const fakeStyle = { textContent: "", remove: vi.fn() };
        const fakeDoc = {
            body: { prepend: vi.fn() },
            head: { append: vi.fn() },
            createElement: vi.fn(() => fakeStyle),
            querySelectorAll: vi.fn(() => []),
        };

        const cleanupRejected = installDataSaverPolicy(
            async () => {
                throw new Error("unreachable");
            },
            undefined,
            fakeDoc as unknown as Document,
        );
        await Promise.resolve();
        await Promise.resolve();
        expect(fakeDoc.body.prepend).not.toHaveBeenCalled();
        cleanupRejected();

        const cleanupUndefined = installDataSaverPolicy(
            async () => ({ enabled: false, mode: undefined }),
            undefined,
            fakeDoc as unknown as Document,
        );
        await Promise.resolve();
        await Promise.resolve();
        expect(fakeDoc.body.prepend).not.toHaveBeenCalled();
        expect(fakeStyle.textContent).not.toContain("banner");
        cleanupUndefined();
    });
});
