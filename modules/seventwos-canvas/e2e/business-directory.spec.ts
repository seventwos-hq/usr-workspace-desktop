/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { expect, test } from "@playwright/test";

for (const viewport of [
    { width: 1280, height: 900 },
    { width: 390, height: 844 },
]) {
    test(`Business Directory ${viewport.width}px`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await page.goto("/business-directory.html");
        await expect(page.getByRole("heading", { name: "Find focused expertise" })).toBeVisible();
        await expect(page.getByRole("complementary", { name: "Private Context Draft" })).toBeVisible();
        await page.getByRole("button", { name: "Deliverables" }).click();
        await expect(page.getByText("90-day action plan")).toBeVisible();
        await page.getByRole("button", { name: "Request an isolated room" }).click();
        await expect(page.getByRole("status")).toContainText("No request was sent");
        await page.screenshot({ path: `test-results/business-directory-${viewport.width}.png`, fullPage: true });
    });
}

test("Small remains a clean off-state", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/business-directory.html?tier=small");
    await expect(page.getByRole("heading", { name: "Directory is off for Small" })).toBeVisible();
    await expect(page.getByLabel("Draft context")).toHaveCount(0);
    await page.screenshot({ path: "test-results/business-directory-small-390.png", fullPage: true });
});
