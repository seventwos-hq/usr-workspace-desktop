/*
Copyright 2026 Seventwos.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { packageBrandingBytes } from "../scripts/prepare-web-bundle.js";

interface BrandingManifest {
    approvedMaster: {
        sha256: string;
        replacementStatus: string;
    };
    surfaces: {
        id: string;
        target: "native" | "webapp";
        sourcePath: string;
        packagePaths: string[];
        sha256: string;
        owner: string;
        rights: string;
        replacementStatus: string;
    }[];
    elementFingerprints: {
        packagePath: string;
        sha256: string;
    }[];
}

const desktopDir = path.join(import.meta.dirname, "..");
const brandingDir = path.join(desktopDir, "branding");

describe("Seventwos branding manifest", () => {
    it("keeps the approved SVG checkout bytes identical to the committed source blob", async () => {
        const relativePath = "apps/desktop/branding/assets/seventwos-2-7.svg";
        const checkout = await fs.readFile(path.join(desktopDir, "branding", "assets", "seventwos-2-7.svg"));
        const committed = execFileSync("git", [
            "-C",
            path.join(desktopDir, "..", ".."),
            "show",
            `HEAD:${relativePath}`,
        ]);

        expect(checkout).toEqual(committed);
    });

    it("binds every owned source and native package path to its approved hash", async () => {
        const manifest = JSON.parse(
            await fs.readFile(path.join(brandingDir, "manifest.json"), "utf8"),
        ) as BrandingManifest;

        expect(manifest.approvedMaster.replacementStatus).toBe("approved");
        expect(manifest.surfaces.every(({ replacementStatus }) => replacementStatus === "replaced")).toBe(true);
        for (const surface of manifest.surfaces) {
            expect(surface.owner).toBe("Seventwos");
            expect(surface.rights).not.toHaveLength(0);
            const source = await fs.readFile(path.join(brandingDir, surface.sourcePath));
            const packaged = packageBrandingBytes(surface.sourcePath, source);
            expect({ id: surface.id, hash: createHash("sha256").update(packaged).digest("hex") }).toEqual({
                id: surface.id,
                hash: surface.sha256,
            });

            if (surface.target === "native") {
                for (const packagePath of surface.packagePaths) {
                    const output = await fs.readFile(path.join(desktopDir, packagePath));
                    const outputHash = createHash("sha256").update(output).digest("hex");
                    expect({ path: packagePath, hash: outputHash }).toEqual({
                        path: packagePath,
                        hash: surface.sha256,
                    });
                    expect(
                        manifest.elementFingerprints.some(
                            (fingerprint) =>
                                fingerprint.packagePath === packagePath && fingerprint.sha256 === outputHash,
                        ),
                    ).toBe(false);
                }
            }
        }
    });
});
