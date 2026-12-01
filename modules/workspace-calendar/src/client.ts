/* Copyright 2026 Element Creations Ltd. SPDX-License-Identifier: AGPL-3.0-only */

export interface EventType {
    id: string;
    slug: string;
    title: string;
    duration_minutes: number;
    host?: string;
    timezone?: string;
}
export interface Slot {
    start_utc: string;
    end_utc: string;
}
export interface CalendarEvent {
    id: string;
    title: string;
    start_utc: string;
    end_utc: string;
    status?: "confirmed" | "pending" | "external";
    source?: string;
    booking_ref?: string;
}
export interface Booking extends CalendarEvent {
    booking_ref: string;
}
export interface CalendarRecord {
    id: string;
    name: string;
}
export interface Availability {
    timezone?: string;
    weekly?: Record<string, { start: string; end: string }[]>;
}
export interface ExternalLink {
    id: string;
    provider: string;
    name: string;
    last_synced_at?: string | null;
}
export class ApiError extends Error {
    public constructor(
        message: string,
        public readonly status: number,
    ) {
        super(message);
        this.name = "ApiError";
    }
}

type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
const headers = { "Content-Type": "application/json" };

export class SchedulingClient {
    public constructor(private readonly fetcher: Fetcher = (input, init) => fetch(input, init)) {}

    private async request<T>(path: string, init?: RequestInit, raw = false): Promise<T> {
        const response = await this.fetcher(`/api/scheduling/v1${path}`, { credentials: "same-origin", ...init });
        if (!response.ok) {
            let message = `Scheduling request failed (${response.status})`;
            try {
                const body = (await response.json()) as { error?: string; message?: string };
                message = body.message || body.error || message;
            } catch {
                // Keep the response status even when the error body is not JSON.
            }
            throw new ApiError(message, response.status);
        }
        return (raw ? response.blob() : response.json()) as Promise<T>;
    }

    public eventTypes(): Promise<EventType[]> {
        return this.request("/event-types");
    }
    public createEventType(body: object): Promise<EventType> {
        return this.request("/event-types", { method: "POST", headers, body: JSON.stringify(body) });
    }
    public updateEventType(id: string, body: object): Promise<EventType> {
        return this.request(`/event-types/${encodeURIComponent(id)}`, {
            method: "PATCH",
            headers,
            body: JSON.stringify(body),
        });
    }
    public deleteEventType(id: string): Promise<void> {
        return this.request(`/event-types/${encodeURIComponent(id)}`, { method: "DELETE" });
    }
    public slots(slug: string, from: Date, to: Date, timezone: string): Promise<{ slots: Slot[] }> {
        const query = new URLSearchParams({ from: from.toISOString(), to: to.toISOString(), tz: timezone });
        return this.request(`/event-types/${encodeURIComponent(slug)}/slots?${query}`);
    }
    public events(): Promise<CalendarEvent[]> {
        return this.request("/events");
    }
    public createEvent(body: object): Promise<CalendarEvent> {
        return this.request("/events", { method: "POST", headers, body: JSON.stringify(body) });
    }
    public updateEvent(id: string, body: object): Promise<CalendarEvent> {
        return this.request(`/events/${encodeURIComponent(id)}`, {
            method: "PATCH",
            headers,
            body: JSON.stringify(body),
        });
    }
    public deleteEvent(id: string): Promise<void> {
        return this.request(`/events/${encodeURIComponent(id)}`, { method: "DELETE" });
    }
    public calendars(): Promise<CalendarRecord[]> {
        return this.request("/calendars");
    }
    public createCalendar(body: object): Promise<CalendarRecord> {
        return this.request("/calendars", { method: "POST", headers, body: JSON.stringify(body) });
    }
    public availability(id: string): Promise<Availability> {
        return this.request(`/calendars/${encodeURIComponent(id)}/availability`);
    }
    public updateAvailability(id: string, body: object): Promise<Availability> {
        return this.request(`/calendars/${encodeURIComponent(id)}/availability`, {
            method: "PUT",
            headers,
            body: JSON.stringify(body),
        });
    }
    public bookings(): Promise<Booking[]> {
        return this.request("/bookings");
    }
    public book(body: object): Promise<{ booking_ref: string }> {
        return this.request("/bookings", { method: "POST", headers, body: JSON.stringify(body) });
    }
    public bookingAction(
        ref: string,
        action: "confirm" | "reschedule" | "cancel",
        body: object = {},
    ): Promise<Booking> {
        return this.request(`/bookings/${encodeURIComponent(ref)}/${action}`, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
        });
    }
    public bookingIcs(ref: string): Promise<Blob> {
        return this.request(`/bookings/${encodeURIComponent(ref)}/ics`, undefined, true);
    }
    public externalLinks(): Promise<ExternalLink[]> {
        return this.request("/external-links");
    }
    public createExternalLink(body: object): Promise<ExternalLink> {
        return this.request("/external-links", { method: "POST", headers, body: JSON.stringify(body) });
    }
    public deleteExternalLink(id: string): Promise<void> {
        return this.request(`/external-links/${encodeURIComponent(id)}`, { method: "DELETE" });
    }
    public syncExternalLink(id: string): Promise<ExternalLink> {
        return this.request(`/external-links/${encodeURIComponent(id)}/sync`, { method: "POST" });
    }
}
