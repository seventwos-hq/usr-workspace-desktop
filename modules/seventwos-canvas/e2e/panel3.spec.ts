/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { test, expect, type Page } from "@playwright/test";
const fixture = "http://127.0.0.1:4188/panel3.html";

async function openPanel3(page: Page, colorScheme: "light" | "dark", zoom = 1): Promise<void> {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.goto(fixture);
    await expect(page.getByRole("tablist", { name: "Canvas views" })).toBeVisible();
    await page.evaluate(
        ({ colorScheme, zoom }) => {
            document.documentElement.dataset.theme = colorScheme;
            document.documentElement.style.zoom = String(zoom);
        },
        { colorScheme, zoom },
    );
}

async function expectVisibleFocus(page: Page): Promise<void> {
    const focus = await page.evaluate(() => {
        const element = document.activeElement;
        if (!(element instanceof HTMLElement)) return null;
        const bounds = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
            label: element.getAttribute("aria-label") ?? element.textContent?.trim(),
            focusVisible: element.matches(":focus-visible"),
            visible:
                bounds.width > 0 &&
                bounds.height > 0 &&
                bounds.right > 0 &&
                bounds.bottom > 0 &&
                bounds.left < innerWidth &&
                bounds.top < innerHeight,
            outline:
                style.outlineStyle !== "none" ||
                style.boxShadow !== "none" ||
                element.classList.contains("seventwos-canvas__splitter"),
        };
    });
    expect(focus).toMatchObject({ focusVisible: true, visible: true, outline: true });
}

test("login, room context, reload persistence, and Small tier tabs", async ({ page }) => {
    page.on("pageerror", (error) => console.error("panel3 page error", error));
    await page.goto(fixture);
    await expect(page.getByRole("heading", { name: "Plans", exact: true })).toBeVisible();
    const requests = await page.evaluate(
        () => (window as Window & { panel3ProofRequests: string[] }).panel3ProofRequests,
    );
    expect(requests[0]).toContain("POST http://127.0.0.1:4188/api/session/v1/exchange");
    expect(requests[1]).toBe("POST http://127.0.0.1:4188/api/workspace/v1/context csrf-proof");
    await expect(page.getByText("Private workspace", { exact: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Calendar" })).toHaveCount(0);
    await page.getByRole("tab", { name: "Kanban" }).click();
    await page.reload();
    await expect(page.getByRole("tab", { name: "Kanban" })).toHaveAttribute("aria-selected", "true");
});

test("keyboard tab order, tablist navigation, and recovery paths", async ({ page }) => {
    await openPanel3(page, "light");
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.evaluate(() => {
        const before = document.createElement("button");
        before.id = "before-panel3";
        before.textContent = "Before";
        const after = document.createElement("button");
        after.id = "after-panel3";
        after.textContent = "After";
        document.body.prepend(before);
        document.body.append(after);
    });
    await page.locator("#before-panel3").focus();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("slider", { name: "Resize workspace canvas" })).toBeFocused();
    await expectVisibleFocus(page);
    await page.keyboard.press("Tab");
    const plans = page.getByRole("tab", { name: "Plans" });
    await plans.focus();
    await expect(plans).toBeFocused();
    await expectVisibleFocus(page);
    await expect(page.getByRole("tab")).toHaveCount(6);
    await expect(page.locator('[role="tab"][tabindex="0"]')).toHaveCount(1);
    await page.keyboard.press("ArrowRight");
    const overview = page.getByRole("tab", { name: "Overview" });
    await expect(overview).toBeFocused();
    await expect(overview).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", "seventwos-canvas-tab-overview");
    await page.keyboard.press("Home");
    await expect(plans).toBeFocused();
    const close = page.getByRole("button", { name: "Close workspace canvas" });
    await page.keyboard.press("Shift+Tab");
    await expect(close).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByRole("slider")).toBeFocused();
    await expectVisibleFocus(page);
    await page.locator("#before-panel3").focus();
    await expect(page.locator("#before-panel3")).toBeFocused();
    await page.getByRole("slider").focus();
    await expect(page.getByRole("slider")).toBeFocused();
});

for (const colorScheme of ["light", "dark"] as const) {
    for (const viewport of [
        { width: 1280, height: 800 },
        { width: 390, height: 844 },
    ]) {
        test(`Modeling Enterprise gate ${colorScheme} ${viewport.width}px`, async ({ page }) => {
            await page.setViewportSize(viewport);
            await openPanel3(page, colorScheme);
            const before = await page.evaluate(
                () => (window as Window & { panel3ProofRequests: string[] }).panel3ProofRequests.length,
            );
            await page.getByRole("tab", { name: "Modeling" }).click();
            await expect(page.getByRole("heading", { name: "Modeling is an Enterprise feature" })).toBeVisible();
            const cta = page.getByRole("button", { name: "Request an Enterprise trial" });
            await expect(cta).toBeVisible();
            await cta.click();
            const after = await page.evaluate(
                () => (window as Window & { panel3ProofRequests: string[] }).panel3ProofRequests.length,
            );
            expect(after).toBe(before);
            await page.screenshot({
                path: `e2e/_results/modeling-gate-${colorScheme}-${viewport.width}.png`,
                fullPage: true,
            });
        });
    }
}

test("Enterprise sees Modeling placeholder without trial CTA", async ({ page }) => {
    await page.goto(`${fixture}?tier=enterprise`);
    await page.getByRole("tab", { name: "Modeling" }).click();
    await expect(page.getByRole("heading", { name: "Modeling", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Request an Enterprise trial" })).toHaveCount(0);
});

for (const colorScheme of ["light", "dark"] as const) {
    for (const zoom of [1, 1.25, 2]) {
        test(`${colorScheme} ${zoom * 100}%: bounded keyboard resize and visible focus`, async ({ page }) => {
            await page.setViewportSize({ width: 1440, height: 900 });
            await openPanel3(page, colorScheme, zoom);
            const slider = page.getByRole("slider", { name: "Resize workspace canvas" });
            await slider.focus();
            await slider.press("Home");
            await expect(slider).toHaveAttribute("aria-valuenow", "320");
            const minWidth = await page
                .locator(".seventwos-canvas")
                .evaluate((node) => node.getBoundingClientRect().width);
            expect(minWidth).toBeGreaterThanOrEqual(320 * zoom - 1);
            await slider.press("End");
            await expect(slider).toHaveAttribute("aria-valuenow", "720");
            const maxWidth = await page
                .locator(".seventwos-canvas")
                .evaluate((node) => node.getBoundingClientRect().width);
            expect(maxWidth).toBeLessThanOrEqual((1440 / 2) * zoom + 1);
            await slider.press("ArrowLeft");
            await expect(slider).toHaveAttribute("aria-valuenow", "704");
            await slider.press("ArrowRight");
            await expect(slider).toHaveAttribute("aria-valuenow", "720");
            await expectVisibleFocus(page);

            await page.setViewportSize({ width: 640, height: 900 });
            await expect(slider).toHaveAttribute("aria-valuemax", "320");
            await expect(slider).toHaveAttribute("aria-valuenow", "320");
            await slider.press("ArrowLeft");
            await expect(slider).toHaveAttribute("aria-valuenow", "320");
            await slider.press("ArrowRight");
            await expect(slider).toHaveAttribute("aria-valuenow", "320");
            await slider.press("Tab");
            await page.locator(":focus").scrollIntoViewIfNeeded();
            await expectVisibleFocus(page);
            await page.screenshot({
                path: `e2e/_results/panel3-a11y-${colorScheme}-${zoom * 100}.png`,
                fullPage: true,
            });
        });
    }
}

test("320px viewport and reversed navigation do not trap keyboard users", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 720 });
    await openPanel3(page, "dark", 1);
    const slider = page.getByRole("slider");
    await expect(slider).toHaveAttribute("aria-valuemin", "160");
    await expect(slider).toHaveAttribute("aria-valuemax", "160");
    await expect(slider).toHaveAttribute("aria-valuenow", "160");
    await slider.focus();
    await expectVisibleFocus(page);
    await slider.press("Tab");
    await expect(page.getByRole("button", { name: "Close workspace canvas" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("tab", { name: "Plans" })).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    const last = page.getByRole("tab", { name: "Modeling" });
    await expect(last).toBeFocused();
    await expect(last).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("End");
    await expect(last).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByRole("button", { name: "Close workspace canvas" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(slider).toBeFocused();
    await slider.press("Home");
    await expect(slider).toHaveAttribute("aria-valuenow", "160");
    await slider.press("End");
    await expect(slider).toHaveAttribute("aria-valuenow", "160");
    await expectVisibleFocus(page);
    await page.screenshot({ path: "e2e/_results/panel3-a11y-dark-320-mobile.png", fullPage: true });
});
