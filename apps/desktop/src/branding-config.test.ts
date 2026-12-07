/*
Copyright 2026 Seventwos.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const WELCOME_LOGO_SHA256 = "8a1e52cac6aa62ce59b866750dedcb9eff3df713b7e584bae1e783c81f310ec3";
const WELCOME_LOGO_PREFIX = "data:image/png;base64,";

function readWelcomeLogo(variant: "preview" | "release"): Buffer {
    const configPath = path.join(import.meta.dirname, "..", "seventwos.com", variant, "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8")) as {
        branding?: {
            auth_header_logo_url?: string;
            logo_link_url?: string;
        };
    };

    expect(config.branding?.logo_link_url).toBe("https://seventwos.com/");
    expect(config.branding?.auth_header_logo_url).toMatch(new RegExp(`^${WELCOME_LOGO_PREFIX}`));
    return Buffer.from(config.branding!.auth_header_logo_url!.slice(WELCOME_LOGO_PREFIX.length), "base64");
}

function assertVerifiedWelcomeLogo(logo: Buffer): void {
    expect(logo.subarray(1, 4).toString("ascii")).toBe("PNG");
    expect(logo.readUInt32BE(16)).toBe(192);
    expect(logo.readUInt32BE(20)).toBe(192);
    expect(logo[25]).toBe(6);
    expect(createHash("sha256").update(logo).digest("hex")).toBe(WELCOME_LOGO_SHA256);
}

describe("Seventwos welcome branding", () => {
    it.each(["preview", "release"] as const)("packages the verified Seventwos logo for %s", (variant) => {
        const logo = readWelcomeLogo(variant);

        assertVerifiedWelcomeLogo(logo);
    });

    it("keeps release and preview on the same welcome asset", () => {
        expect(readWelcomeLogo("release")).toEqual(readWelcomeLogo("preview"));
    });

    it("rejects a tampered welcome asset", () => {
        const logo = readWelcomeLogo("release");
        const tampered = Buffer.from(logo);
        tampered[tampered.length - 1] ^= 1;

        expect(() => assertVerifiedWelcomeLogo(tampered)).toThrow();
    });
});
