/* Copyright 2026 Element Creations Ltd. SPDX-License-Identifier: AGPL-3.0-only */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Calendar, inputDateInTimezone, SchedulingClient } from "./Calendar";
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});
const eventType = {
    id: "quick",
    slug: "quick-chat",
    title: "Quick chat",
    duration_minutes: 30,
    host: "Workspace host",
};
const hostTimezone = new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const slotLabel = new Date("2026-12-01T10:00:00Z").toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: hostTimezone,
});
const event = {
    id: "event-1",
    title: "Planning",
    start_utc: "2026-12-01T10:00:00Z",
    end_utc: "2026-12-01T10:30:00Z",
    booking_ref: "BK-1",
};
function fetcher(overrides: Record<string, Response | Error> = {}) {
    return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const method = init?.method || (input instanceof Request ? input.method : "GET");
        const url = input instanceof Request ? input.url : input.toString(),
            key = Object.keys(overrides).find((item) => url.includes(item));
        if (key && !(key === "/bookings" && method === "GET")) {
            const value = overrides[key];
            if (value instanceof Error) throw value;
            return value.clone();
        }
        if (url.includes("/slots?"))
            return new Response(
                JSON.stringify({ slots: [{ start_utc: "2026-12-01T10:00:00Z", end_utc: "2026-12-01T10:30:00Z" }] }),
            );
        if (url.includes("/event-types")) return new Response(JSON.stringify([eventType]));
        if (url.endsWith("/events")) return new Response(JSON.stringify([event]));
        if (url.endsWith("/bookings"))
            return new Response(JSON.stringify(method === "GET" ? [] : { booking_ref: "BK-42" }));
        if (url.endsWith("/calendars")) return new Response(JSON.stringify([{ id: "cal", name: "Workspace" }]));
        if (url.includes("/availability"))
            return new Response(JSON.stringify({ weekly: { monday: [{ start: "09:00", end: "17:00" }] } }));
        if (url.endsWith("/external-links"))
            return new Response(
                JSON.stringify([
                    { id: "google", provider: "google", name: "Google", last_synced_at: "2026-12-01T09:00:00Z" },
                ]),
            );
        if (url.endsWith("/sync"))
            return new Response(
                JSON.stringify({
                    id: "google",
                    provider: "google",
                    name: "Google",
                    last_synced_at: "2026-12-01T10:00:00Z",
                }),
            );
        if (url.endsWith("/ics"))
            return new Response("BEGIN:VCALENDAR", { headers: { "Content-Type": "text/calendar" } });
        return new Response(JSON.stringify({ booking_ref: "BK-42" }));
    });
}
function setup(responses: Record<string, Response | Error> = {}) {
    const f = fetcher(responses);
    render(<Calendar client={new SchedulingClient(f)} today={new Date("2026-12-01T08:00:00Z")} />);
    return f;
}

describe("workspace calendar", () => {
    it("loads real events and completes three-step booking", async () => {
        const f = setup();
        expect(await screen.findByText("Planning")).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: /new event/i }));
        await userEvent.click(await screen.findByRole("button", { name: /quick chat/i }));
        await userEvent.click(
            await within(await screen.findByRole("dialog", { name: "Book an event" })).findByRole("button", {
                name: slotLabel,
            }),
        );
        await userEvent.type(screen.getByLabelText("Name"), "Ada");
        await userEvent.type(screen.getByLabelText("Email"), "ada@example.com");
        await userEvent.click(screen.getByRole("button", { name: /confirm booking/i }));
        expect(await screen.findByText("Booking confirmed")).toBeInTheDocument();
        expect(f).toHaveBeenCalledWith("/api/scheduling/v1/bookings", expect.anything());
    });
    it("renders available slots in the selected timezone", async () => {
        const f = setup();
        await userEvent.click(await screen.findByRole("button", { name: /new event/i }));
        await userEvent.click(await screen.findByRole("button", { name: /quick chat/i }));
        const dialog = await screen.findByRole("dialog", { name: "Book an event" });
        expect(await within(dialog).findByRole("button", { name: slotLabel })).toBeInTheDocument();
        const slotRequest = f.mock.calls.find(([input]) => typeof input === "string" && input.includes("/slots?"));
        const slotUrl = new URL(typeof slotRequest?.[0] === "string" ? slotRequest[0] : "", "http://localhost");
        expect(slotUrl.searchParams.get("tz")).toBe(hostTimezone);
        expect(slotUrl.searchParams.get("from")).toBe("2026-12-01T00:00:00.000Z");
        expect(slotUrl.searchParams.get("to")).toBe("2027-01-01T00:00:00.000Z");
    });
    it("preserves exact event times across non-UTC viewer and browser timezones", async () => {
        const originalResolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
        vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (
            this: Intl.DateTimeFormat,
        ) {
            return { ...originalResolvedOptions.call(this), timeZone: "America/New_York" };
        });
        const f = setup();
        await userEvent.click(await screen.findByText("Planning"));
        const dialog = screen.getByRole("dialog", { name: "Event details" });
        expect(within(dialog).getByLabelText("Start")).toHaveValue("2026-12-01T05:00");
        expect(within(dialog).getByLabelText("End")).toHaveValue("2026-12-01T05:30");
        await userEvent.click(within(dialog).getByRole("button", { name: "Save event" }));
        await waitFor(() => {
            const update = f.mock.calls.find(
                ([input, init]) =>
                    typeof input === "string" && input.endsWith("/events/event-1") && init?.method === "PATCH",
            );
            expect(update).toBeDefined();
            expect(JSON.parse(typeof update?.[1]?.body === "string" ? update[1].body : "{}")).toMatchObject({
                start_utc: "2026-12-01T10:00:00.000Z",
                end_utc: "2026-12-01T10:30:00.000Z",
            });
        });
    });
    it("parses optional-second event times in the viewer timezone", () => {
        expect(inputDateInTimezone("2026-12-01T05:45", "America/New_York")?.toISOString()).toBe(
            "2026-12-01T10:45:00.000Z",
        );
    });
    it("rejects impossible event dates without issuing an update", async () => {
        const f = setup();
        await userEvent.click(await screen.findByText("Planning"));
        const dialog = screen.getByRole("dialog", { name: "Event details" });
        const start = within(dialog).getByLabelText("Start") as HTMLInputElement;
        Object.defineProperty(start, "value", { configurable: true, value: "2026-02-30T10:00" });
        start.form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        expect(await within(dialog).findByRole("alert")).toHaveTextContent("Enter valid start and end times");
        expect(
            f.mock.calls.some(
                ([input, init]) =>
                    typeof input === "string" && input.endsWith("/events/event-1") && init?.method === "PATCH",
            ),
        ).toBe(false);
    });
    it("keeps HTTP status and reports event load failures", async () => {
        const f = vi
            .fn()
            .mockImplementation(() =>
                Promise.resolve(new Response(JSON.stringify({ message: "nope" }), { status: 503 })),
            );
        await expect(new SchedulingClient(f).events()).rejects.toMatchObject({ status: 503 });
        render(<Calendar client={new SchedulingClient(f)} />);
        expect(await screen.findByRole("alert")).toHaveTextContent("nope");
    });
    it("shows failed slots and booking without fallback data", async () => {
        setup({
            "/slots?": new Response("", { status: 500 }),
        });
        await userEvent.click(await screen.findByRole("button", { name: /new event/i }));
        await userEvent.click(await screen.findByRole("button", { name: /quick chat/i }));
        expect(
            await within(screen.getByRole("dialog", { name: "Book an event" })).findByRole("alert"),
        ).toHaveTextContent("Scheduling request failed");
        // Re-render a book failure after a valid slot response.
        cleanup();
        render(
            <Calendar
                client={
                    new SchedulingClient(
                        fetcher({
                            "/bookings": new Response(JSON.stringify({ message: "booking failed" }), { status: 422 }),
                        }),
                    )
                }
                today={new Date("2026-12-01T08:00:00Z")}
            />,
        );
        await userEvent.click(await screen.findByRole("button", { name: /new event/i }));
        await userEvent.click(await screen.findByRole("button", { name: /quick chat/i }));
        await userEvent.click(
            await within(await screen.findByRole("dialog", { name: "Book an event" })).findByRole("button", {
                name: slotLabel,
            }),
        );
        await userEvent.type(screen.getByLabelText("Name"), "Ada");
        await userEvent.type(screen.getByLabelText("Email"), "ada@example.com");
        await userEvent.click(screen.getByRole("button", { name: /confirm booking/i }));
        expect(
            await within(screen.getByRole("dialog", { name: "Book an event" })).findByRole("alert"),
        ).toHaveTextContent("booking failed");
    });
    it("uses server 403 to show WebAccess disabled on list and sync", async () => {
        setup({ "/external-links": new Response("{}", { status: 403 }) });
        await userEvent.click(await screen.findByRole("button", { name: "External sync" }));
        expect(await screen.findByText("WebAccess is disabled")).toBeInTheDocument();
        cleanup();
        setup({ "/sync": new Response("{}", { status: 403 }) });
        await userEvent.click(await screen.findByRole("button", { name: "External sync" }));
        await userEvent.click(await screen.findByRole("button", { name: "Sync now" }));
        expect(await screen.findByText("WebAccess is disabled")).toBeInTheDocument();
    });
    it.each(["reschedule", "cancel"] as const)("reports failed %s", async (action) => {
        setup({ [`/${action}`]: new Response(JSON.stringify({ message: `${action} failed` }), { status: 409 }) });
        await userEvent.click(await screen.findByText("Planning"));
        await userEvent.click(screen.getByRole("button", { name: action === "reschedule" ? "Reschedule" : "Cancel" }));
        await waitFor(() =>
            expect(within(screen.getByRole("dialog")).getByRole("alert")).toHaveTextContent(`${action} failed`),
        );
    });
});
