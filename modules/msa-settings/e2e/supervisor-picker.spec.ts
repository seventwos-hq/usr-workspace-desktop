/*
Copyright 2026 Seventwos
SPDX-License-Identifier: AGPL-3.0-only
*/

import { test, expect } from "@playwright/test";

const sizes = [
    { width: 1280, height: 720, name: "desktop" },
    { width: 390, height: 844, name: "mobile" },
] as const;

for (const size of sizes) {
    test(`renders the supervisor picker at ${size.width}px`, { tag: ["@screenshot"] }, async ({ page }) => {
        await page.setViewportSize(size);
        await page.route("http://fixture.test/settings.html", async (route) => {
            await route.fulfill({
                path: `${process.cwd()}/modules/msa-settings/e2e/fixture/settings.html`,
                contentType: "text/html",
            });
        });
        await page.route("http://fixture.test/picker.js", async (route) => {
            await route.fulfill({
                path: `${process.cwd()}/modules/msa-settings/e2e/fixture/picker.js`,
                contentType: "text/javascript",
            });
        });
        await page.route("http://fixture.test/module.js", async (route) => {
            await route.fulfill({
                path: `${process.cwd()}/modules/msa-settings/lib/index.js`,
                contentType: "text/javascript",
            });
        });
        await page.route("http://fixture.test/supervisor-host.js", async (route) => {
            await route.fulfill({
                path: `${process.cwd()}/modules/msa-settings/lib/supervisor-host.js`,
                contentType: "text/javascript",
            });
        });
        await page.goto("http://fixture.test/settings.html");
        const picker = page.getByRole("region", { name: "Supervisor model" });
        await expect(picker).toBeVisible();
        const options = picker.getByRole("combobox").locator("option");
        await expect(options).toHaveCount(3);
        await expect(options).toHaveText(["Off", "remote-model-2026", "Private Endpoint"]);
        await expect(options.filter({ hasText: /^Private Endpoint$/ })).toHaveCount(1);
        await expect(picker.getByRole("combobox")).toHaveValue("remote-model-2026");
        await expect(picker.getByRole("status")).toContainText("Private Endpoint");
        await picker.getByRole("combobox").selectOption("custom");
        await expect(page.getByLabel("Private Endpoint")).toBeVisible();
        await expect(picker.getByRole("status")).toContainText("Private Endpoint");
        await expect(picker).toHaveScreenshot(`supervisor-picker-${size.name}.png`);
    });
}
