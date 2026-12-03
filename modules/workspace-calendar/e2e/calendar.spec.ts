/* Copyright 2026 Element Creations Ltd. SPDX-License-Identifier: AGPL-3.0-only */
import { expect, test, type Page } from "@playwright/test";

async function mockApi(page: Page, syncStatus = 200): Promise<void> {
    await page.route("/api/scheduling/v1/**", async (route) => {
        const url = new URL(route.request().url()),
            path = url.pathname,
            method = route.request().method();
        if (path.endsWith("/sync"))
            return route.fulfill({
                status: syncStatus,
                json:
                    syncStatus === 403
                        ? { message: "WebAccess is disabled" }
                        : { id: "g", name: "Google", provider: "google", last_synced_at: "2026-12-01T11:00:00Z" },
            });
        if (path.endsWith("/slots"))
            return route.fulfill({
                json: { slots: [{ start_utc: "2026-12-02T10:00:00Z", end_utc: "2026-12-02T10:30:00Z" }] },
            });
        if (path.endsWith("/event-types"))
            return route.fulfill({
                json: [{ id: "q", slug: "quick", title: "Quick chat", duration_minutes: 30, host: "Workspace host" }],
            });
        if (path.endsWith("/events"))
            return route.fulfill({
                json:
                    method === "GET"
                        ? [
                              {
                                  id: "e",
                                  title: "Product sync",
                                  start_utc: "2026-12-01T09:00:00Z",
                                  end_utc: "2026-12-01T09:30:00Z",
                                  status: "confirmed",
                              },
                          ]
                        : {
                              id: "new",
                              title: "New event",
                              start_utc: "2026-12-02T10:00:00Z",
                              end_utc: "2026-12-02T10:30:00Z",
                          },
            });
        if (path.endsWith("/bookings"))
            return route.fulfill({ json: method === "GET" ? [] : { booking_ref: "BK-42" } });
        if (path.endsWith("/calendars")) return route.fulfill({ json: [{ id: "cal", name: "Workspace" }] });
        if (path.endsWith("/availability"))
            return route.fulfill({ json: { weekly: { monday: [{ start: "09:00", end: "17:00" }] } } });
        if (path.endsWith("/external-links"))
            return route.fulfill({
                json: [{ id: "g", name: "Google", provider: "google", last_synced_at: "2026-12-01T09:00:00Z" }],
            });
        return route.fulfill({ json: {} });
    });
}

test("interactive calendar and booking flow", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await mockApi(page);
    await page.goto("/fixture.html");
    await expect(page.getByRole("button", { name: "Calendar" })).toBeVisible();
    await expect(page.locator("#portal-toast")).toHaveCSS("grid-column-start", "auto");
    await page.getByRole("button", { name: "Calendar" }).click();
    await page.getByRole("button", { name: "Agenda" }).click();
    await expect(page.getByRole("button", { name: /product sync/i })).toBeVisible();
    await page.getByRole("button", { name: "Month", exact: true }).click();
    await page.getByRole("button", { name: "Week" }).click();
    await page.getByRole("button", { name: /new event/i }).click();
    await page.getByRole("button", { name: /quick chat/i }).click();
    await page.getByRole("button", { name: "10:00" }).click();
    await page.getByLabel("Name").fill("Ada");
    await page.getByLabel("Email").fill("ada@example.com");
    await page.getByRole("button", { name: /confirm booking/i }).click();
    await expect(page.getByText("Booking confirmed")).toBeVisible();
});

test("external sync 403 drives WebAccess banner", async ({ page }) => {
    await mockApi(page, 403);
    await page.goto("/fixture.html");
    await page.getByRole("button", { name: "Calendar" }).click();
    await page.getByRole("button", { name: "External sync" }).click();
    await page.getByRole("button", { name: "Sync now" }).click();
    await expect(
        page.getByRole("dialog", { name: "External sync" }).getByText("WebAccess is disabled", { exact: true }).last(),
    ).toBeVisible();
});

for (const theme of ["light", "dark"] as const)
    for (const [name, width] of [
        ["desktop", 1440],
        ["mobile", 390],
    ] as const)
        test(`${theme} ${name} screenshot`, async ({ page }) => {
            await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
            await mockApi(page);
            await page.goto(`/fixture.html${theme === "dark" ? "?dark" : ""}`);
            await expect(page.getByRole("button", { name: "Calendar" })).toBeVisible();
            await page.getByRole("button", { name: "Kanban" }).click();
            await expect(page.getByText("Launch workspace")).toBeVisible();
            await page.getByRole("button", { name: "Gantt" }).click();
            await expect(page.getByText("Launch workspace")).toBeVisible();
            await page.getByRole("button", { name: "Calendar" }).click();
            await expect(page.getByText("Product sync")).toBeVisible();
            if (width === 390) {
                await page.getByRole("button", { name: "Close workspace canvas" }).click();
                await expect(page.getByRole("button", { name: "Open workspace canvas" })).toBeVisible();
                await page.getByRole("button", { name: "Open workspace canvas" }).click();
                await expect(page.getByRole("button", { name: "Calendar" })).toBeVisible();
            }
            await page.screenshot({
                path: `modules/workspace-calendar/e2e/screenshots/${theme}-${name}.png`,
                fullPage: true,
            });
        });
