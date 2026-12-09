/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/
import { test, expect } from "@playwright/test";

const fixture = "http://127.0.0.1:4186/fixture.html?tier=small";

test.describe("P0-A6 Small Files & Memory", () => {
    for (const viewport of [
        { name: "desktop", width: 1280, height: 900 },
        { name: "mobile", width: 390, height: 844 },
    ]) {
        for (const theme of ["light", "dark"]) {
            test(`${viewport.name} ${theme}: folders and blocked scanned upload`, async ({ page }) => {
                await page.setViewportSize(viewport);
                await page.goto(`${fixture}&theme=${theme}`);
                await expect(page.getByText("Launch brief v2", { exact: true })).toBeVisible();
                await expect(page.getByRole("heading", { name: "Vault", exact: true })).toBeVisible();
                await expect(page.getByRole("button", { name: "All files 3" })).toHaveAttribute(
                    "aria-pressed",
                    "true",
                );
                await page.getByRole("button", { name: "Brand 1" }).click();
                await expect(page.getByText("Brand voice notes", { exact: true })).toBeVisible();
                await expect(page.getByText("Launch brief v2", { exact: true })).toHaveCount(0);
                await page.getByRole("button", { name: "All files 3" }).click();

                await page.getByLabel("Upload text-native file").setInputFiles({
                    name: "scanned-contract.png",
                    mimeType: "image/png",
                    buffer: Buffer.from("not-text-native"),
                });
                await expect(page.getByRole("status", { name: "Upload notice" })).toHaveText(
                    "Scanned documents need the Paid OCR add-on.",
                );
                await expect(page.getByText("3 documents", { exact: true })).toHaveCount(1);
                expect(await page.evaluate(() =>
                    (window as Window & { memoryFixtureUploadAttempts: () => number }).memoryFixtureUploadAttempts(),
                )).toBe(0);
                expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
                const panelWidth = await page.locator(".memory-proof").evaluate((node) => node.getBoundingClientRect().width);
                expect(panelWidth).toBeGreaterThanOrEqual(319);
                expect(panelWidth).toBeLessThanOrEqual(viewport.width / 2 + (viewport.name === "mobile" ? viewport.width / 2 : 0));
                await page.screenshot({
                    path: `e2e/_results/p0-a6-small-${viewport.name}-${theme}-blocked-upload.png`,
                    fullPage: true,
                });
            });
        }
    }

    test("facade rejection preserves the list and never reports success", async ({ page }) => {
        await page.goto(`${fixture}&upload=reject&theme=light`);
        await expect(page.getByText("Launch brief v2", { exact: true })).toBeVisible();
        await page.getByLabel("Upload text-native file").setInputFiles({
            name: "notes.txt",
            mimeType: "text/plain",
            buffer: Buffer.from("Project notes"),
        });
        await expect(page.getByRole("status", { name: "Upload notice" })).toHaveText(
            "Upload was rejected. Your files were not changed.",
        );
        await expect(page.getByText(/added to Files & Memory/)).toHaveCount(0);
        await expect(page.getByText("3 documents", { exact: true })).toHaveCount(1);
        expect(await page.evaluate(() =>
            (window as Window & { memoryFixtureUploadAttempts: () => number }).memoryFixtureUploadAttempts(),
        )).toBe(1);
    });
});
