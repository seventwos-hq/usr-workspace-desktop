/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { test, expect } from "@playwright/test";
const fixture = "http://127.0.0.1:4186/panel3.html";

test("login, room context, reload persistence, and Small tier tabs", async ({ page }) => {
    page.on("pageerror", (error) => console.error("panel3 page error", error));
    await page.goto(fixture);
    await expect(page.getByRole("heading", { name: "Plans", exact: true })).toBeVisible();
    const requests = await page.evaluate(() => (window as Window & { panel3ProofRequests: string[] }).panel3ProofRequests);
    expect(requests[0]).toContain("POST /api/session/v1/exchange");
    expect(requests[1]).toBe("POST /api/workspace/v1/context csrf-proof");
    await expect(page.getByText("Private workspace", { exact: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Calendar" })).toHaveCount(0);
    await page.getByRole("tab", { name: "Kanban" }).click();
    await page.reload();
    await expect(page.getByRole("tab", { name: "Kanban" })).toHaveAttribute("aria-selected", "true");
});

test.describe("Panel3 width at browser zoom", () => {
    for (const zoom of [1, 1.25, 2]) test(`${zoom * 100}%`, async ({ page }) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(fixture);
        await page.evaluate((scale) => { document.documentElement.style.zoom = String(scale); }, zoom);
        const slider = page.getByRole("slider", { name: "Resize workspace canvas" });
        await slider.press("Home");
        expect(await page.locator(".seventwos-canvas").evaluate((node) => node.getBoundingClientRect().width)).toBeGreaterThanOrEqual(320 * zoom - 1);
        await slider.press("End");
        const width = await page.locator(".seventwos-canvas").evaluate((node) => node.getBoundingClientRect().width);
        expect(width).toBeLessThanOrEqual((1440 / 2) * zoom + 1);
        await page.screenshot({ path: `e2e/_results/panel3-${zoom * 100}.png`, fullPage: true });
    });
});
