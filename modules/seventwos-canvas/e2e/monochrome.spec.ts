/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { expect, test } from "@playwright/test";

const evidence = process.env.CANVAS_MONOCHROME_EVIDENCE ?? "/tmp/canvas-monochrome-evidence";
const channels = (value: string): number[] =>
    value
        .split(/[^0-9.]+/)
        .filter(Boolean)
        .slice(0, 3)
        .map(Number);

function luminance(rgb: number[]): number {
    const linear = rgb.map((channel) => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}

function contrast(foreground: number[], background: number[]): number {
    const [high, low] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
    return (high + 0.05) / (low + 0.05);
}

for (const theme of ["light", "dark"] as const) {
    for (const viewport of [
        { name: "desktop-1280", width: 1280, height: 720 },
        { name: "mobile-390", width: 390, height: 844 },
    ]) {
        test(`${theme} ${viewport.name}: Compound tokens remain monochrome and legible`, async ({ page }) => {
            await page.setViewportSize(viewport);
            await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
            await page.goto(`http://127.0.0.1:4188/monochrome.html?theme=${theme}`);
            const canvas = page.locator(".seventwos-canvas");
            await expect(canvas).toBeVisible();
            await expect(page.getByRole("tab", { name: "Kanban" })).toHaveAttribute("aria-selected", "true");
            await expect(page.getByText("Polish desktop navigation", { exact: true })).toBeVisible();

            const colors = await canvas.locator("*").evaluateAll((elements) =>
                elements.flatMap((element) => {
                    if (!(element instanceof HTMLElement) || element.getBoundingClientRect().width === 0) return [];
                    const style = getComputedStyle(element);
                    return [
                        { name: element.className, property: "color", value: style.color },
                        { name: element.className, property: "background", value: style.backgroundColor },
                        { name: element.className, property: "border", value: style.borderTopColor },
                    ];
                }),
            );
            const chromatic = colors.filter(({ value }) => {
                const rgb = channels(value);
                return rgb.length === 3 && !(rgb[0] === rgb[1] && rgb[1] === rgb[2]);
            });
            expect(chromatic, "Every rendered Canvas paint must be achromatic").toEqual([]);

            const palette = await canvas.evaluate((element) => {
                const style = getComputedStyle(element);
                const card = getComputedStyle(element.querySelector(".seventwos-kanban__card")!);
                const secondary = getComputedStyle(element.querySelector(".seventwos-kanban__card span")!);
                return {
                    canvas: style.backgroundColor,
                    primary: style.color,
                    card: card.backgroundColor,
                    secondary: secondary.color,
                };
            });
            expect(contrast(channels(palette.primary), channels(palette.canvas))).toBeGreaterThanOrEqual(7);
            expect(contrast(channels(palette.secondary), channels(palette.card))).toBeGreaterThanOrEqual(4.5);
            expect(palette.primary).not.toBe(palette.canvas);
            expect(palette.secondary).not.toBe(palette.card);

            await page.screenshot({ path: `${evidence}/${theme}-${viewport.name}-kanban.png`, fullPage: true });
        });
    }
}
