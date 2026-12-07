/*
Copyright 2026 Seventwos.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { test as base, expect } from "../../playwright/element-web-test.ts";
import { SIGNED_THEMES, TEST_PUBLIC_KEY } from "../fixtures/signed-themes.ts";

const test = base.extend<{
    themeMode: "light" | "dark";
}>({
    themeMode: ["light", { option: true }],
});

for (const mode of ["light", "dark"] as const) {
    test.describe(`${mode} S2DL overlay`, () => {
        test.use({
            themeMode: mode,
            config: {
                "org.seventwos.workspace.viz": {
                    theme_url: "https://theme.example.test/current.json",
                    mode,
                    trusted_keys: { "s2-theme-2026-v1": TEST_PUBLIC_KEY },
                },
            },
        });

        test.beforeEach(async ({ context }) => {
            await context.route("https://theme.example.test/current.json", async (route) => {
                await route.fulfill({
                    contentType: "application/json",
                    body: JSON.stringify(SIGNED_THEMES[mode]),
                });
            });
        });

        test(
            "applies theme accessibly and captures the protected overlay",
            { tag: ["@screenshot"] },
            async ({ page, axe }) => {
                await page.goto("/");
                const status = page.getByTestId("s2dl-viz");
                await expect(status).toHaveAttribute("data-s2dl-theme-status", "active");
                await expect(status.getByRole("status")).toContainText(`Signed S2DL ${mode} theme active`);
                await expect(axe).toHaveNoViolations();
                await expect(status).toMatchScreenshot(`${mode}-status.png`);
            },
        );
    });
}
