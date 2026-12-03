/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { test, expect } from "@playwright/test";
const fixture = "http://127.0.0.1:4174/fixture.html";
test.describe("Files and Vault screenshots", () => {
    for (const tier of ["small", "medium"] as const)
        for (const viewport of [
            { name: "desktop", width: 1280, height: 800 },
            { name: "mobile", width: 390, height: 844 },
        ])
            test(`${tier} ${viewport.name}`, async ({ page }) => {
                await page.setViewportSize(viewport);
                await page.goto(`${fixture}?tier=${tier}`);
                await expect(
                    page.getByRole("heading", { name: tier === "small" ? "Files & Memory" : "All documents" }),
                ).toBeVisible();
                await page.screenshot({
                    path: `e2e/_results/memory-docs-${tier}-${viewport.name}.png`,
                    fullPage: true,
                });
            });
});
