/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { test, expect } from "@playwright/test";
const fixture = "http://127.0.0.1:4186/fixture.html";
test.describe("Files and Vault screenshots", () => {
    for (const tier of ["small", "medium"] as const)
        for (const viewport of [
            { name: "desktop", width: 1280, height: 800 },
            { name: "mobile", width: 390, height: 844 },
        ])
            test(`${tier} ${viewport.name}`, async ({ page }) => {
                await page.setViewportSize(viewport);
                await page.goto(`${fixture}?tier=${tier}`);
                await expect(page.getByRole("heading", { name: "Vault", exact: true })).toBeVisible();
                await expect(page.getByText(`${tier.toUpperCase()} · FILES & MEMORY`, { exact: true })).toBeVisible();

                const upload = page.getByLabel("Upload text-native file");
                const expectedAccept =
                    tier === "medium" ? ".txt,.md,.markdown,.csv,.json,.pdf,image/*" : ".txt,.md,.markdown,.csv,.json,.pdf";
                await expect(upload).toHaveAttribute("accept", expectedAccept);
                await upload.setInputFiles({ name: "scan.png", mimeType: "image/png", buffer: Buffer.from("scan") });
                const expectedNotice =
                    tier === "medium"
                        ? "scan.png added to Files & Memory."
                        : "Scanned documents need the Paid OCR add-on.";
                await expect(page.getByRole("status")).toHaveText(expectedNotice);
                const expectedQuota = tier === "medium" ? "0.0 MB of 1 TB" : "0.0 MB of 4 GB";
                await expect(page.getByLabel(expectedQuota, { exact: true })).toBeVisible();

                await page.screenshot({
                    path: `e2e/_results/memory-docs-${tier}-${viewport.name}.png`,
                    fullPage: true,
                });
            });
});
