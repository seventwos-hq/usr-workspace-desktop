/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { test, expect, type Page } from "@playwright/test";

const fixture = `http://127.0.0.1:${process.env.WEBACCESS_E2E_PORT ?? "4174"}/webaccess-fixture.html`;
const proofDirectory = "/tmp/p0-a5-proof";
const hash = "a".repeat(64);
const screenshot = async (page: Page, name: string): Promise<void> => {
    await page.screenshot({ path: `${proofDirectory}/${name}.png`, fullPage: true });
};
const expectApprovalDetails = async (page: Page): Promise<void> => {
    await expect(page.getByRole("heading", { name: "Your approval is required" })).toBeVisible();
    await expect(page.getByText("Summarise the public launch notes and release status", { exact: true })).toBeVisible();
    await expect(page.getByText(hash, { exact: true })).toBeVisible();
    const preSubmitImage = page.getByRole("img", { name: "Pre-submit screenshot" });
    await expect(preSubmitImage).toBeVisible();
    await expect(preSubmitImage).toHaveJSProperty("complete", true);
    expect(await preSubmitImage.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    await expect(page.getByText("Launch notes", { exact: true })).toBeVisible();
    await expect(page.getByText("https://example.com/launch-notes", { exact: true })).toBeVisible();
    await expect(page.getByRole("link")).toHaveCount(0);
    await expect(page.getByText("1 sources", { exact: true })).toBeVisible();
    await expect(page.getByText("2.0 MB", { exact: true })).toBeVisible();
    await expect(page.getByText("45 seconds", { exact: true })).toBeVisible();
};

test.describe("P0-A5 WebAccess proof", () => {
    for (const theme of ["light", "dark"] as const) {
        for (const viewport of [
            { name: "desktop", width: 1280, height: 800 },
            { name: "mobile", width: 390, height: 844 },
        ]) {
            test(`${theme} ${viewport.name} disabled and approval states`, async ({ page }) => {
                await page.setViewportSize(viewport);
                await page.goto(`${fixture}?theme=${theme}&state=disabled`);
                await expect(page.getByText("Web access is not provisioned for this workspace.")).toBeVisible();
                await expect(page.locator(".webaccess-view")).toHaveClass(new RegExp(`webaccess-view--${theme}`));
                await screenshot(page, `${theme}-${viewport.name}-disabled`);

                await page.goto(`${fixture}?theme=${theme}&state=approval`);
                await expectApprovalDetails(page);
                await screenshot(page, `${theme}-${viewport.name}-waiting-approval`);

                const approve = page.getByRole("button", { name: "Approve", exact: true });
                await approve.dblclick();
                await expect(page.getByRole("heading", { name: "Web access completed" })).toBeVisible();
                await expect(page.getByTestId("decision-count")).toHaveText("1");
                await expect(page.getByTestId("execution-count")).toHaveText("1");
                await expect(page.getByTestId("last-decision")).toHaveText("approve");
                await expect(page.getByText("Reviewed the approved public source.")).toBeVisible();
                await screenshot(page, `${theme}-${viewport.name}-succeeded`);
            });

            test(`${theme} ${viewport.name} deny never executes`, async ({ page }) => {
                await page.setViewportSize(viewport);
                await page.goto(`${fixture}?theme=${theme}&state=deny`);
                await expectApprovalDetails(page);
                await page.getByRole("button", { name: "Deny", exact: true }).click();
                await expect(page.getByRole("heading", { name: "Web access cancelled" })).toBeVisible();
                await expect(page.getByTestId("decision-count")).toHaveText("1");
                await expect(page.getByTestId("execution-count")).toHaveText("0");
                await expect(page.getByTestId("last-decision")).toHaveText("deny");
                await screenshot(page, `${theme}-${viewport.name}-denied`);
            });
        }
    }

    test("hostile source text cannot navigate", async ({ page }) => {
        const attackerUrl = "https://attacker.test/steal?next=workspace";
        const fixtureUrl = `${fixture}?state=hostile`;
        await page.goto(fixtureUrl);
        await expect(page.getByText(attackerUrl, { exact: true })).toBeVisible();
        await expect(page.getByRole("link")).toHaveCount(0);
        await page.getByText(attackerUrl, { exact: true }).click();
        await expect(page).toHaveURL(fixtureUrl);
    });

    test("explicit dark theme overrides inherited light design tokens", async ({ page }) => {
        await page.goto(`${fixture}?theme=dark`);
        await page.evaluate(() => {
            document.documentElement.style.setProperty("--cpd-color-bg-canvas-default", "rgb(255, 255, 255)");
        });
        await expect(page.locator(".webaccess-view")).toHaveCSS("background-color", "rgb(21, 23, 27)");
        await expect(page.locator(".webaccess-view")).toHaveCSS("color", "rgb(242, 244, 248)");
        await expect(page.locator(".webaccess-view")).toHaveCSS("color-scheme", "dark");
    });
});
