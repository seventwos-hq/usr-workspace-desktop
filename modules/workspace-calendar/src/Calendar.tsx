/* Copyright 2026 Element Creations Ltd. SPDX-License-Identifier: AGPL-3.0-only */
import { useEffect, useMemo, useState, type FormEvent, type ReactElement } from "react";
import {
    ApiError,
    SchedulingClient,
    type Availability,
    type CalendarEvent,
    type CalendarRecord,
    type EventType,
    type ExternalLink,
    type Slot,
} from "./client";
import type { CanvasViewProps } from "@seventwos/seventwos-canvas/registry";
export * from "./client";

type View = "Agenda" | "Week" | "Month";
interface Props extends CanvasViewProps {
    client?: SchedulingClient;
    today?: Date;
    initialView?: View;
}
const DEFAULT_CLIENT = new SchedulingClient();
const DEFAULT_DATE = new Date();
const message = (error: unknown): string => (error instanceof Error ? error.message : "Scheduling request failed");
const inTimezone = (date: Date, timezone: string): { year: number; month: number } => {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: timezone,
        year: "numeric",
        month: "2-digit",
    }).formatToParts(date);
    const value = (type: Intl.DateTimeFormatPartTypes): number =>
        Number(parts.find((part) => part.type === type)?.value);
    return { year: value("year"), month: value("month") };
};
const resolvedTimezone = (): string => {
    try {
        const timezone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (!timezone) return "UTC";
        new Intl.DateTimeFormat("en", { timeZone: timezone }).format();
        return timezone;
    } catch {
        return "UTC";
    }
};
const datetimeParts = (date: Date, timezone: string): number[] | undefined => {
    if (!Number.isFinite(date.getTime())) return undefined;
    try {
        const parts = new Intl.DateTimeFormat("en-CA", {
            timeZone: timezone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hourCycle: "h23",
        }).formatToParts(date);
        const values = ["year", "month", "day", "hour", "minute", "second"].map((type) =>
            Number(parts.find((part) => part.type === type)?.value),
        );
        return values.every(Number.isFinite) ? values : undefined;
    } catch {
        return undefined;
    }
};
const localInputValue = (value: string, timezone: string): string | undefined => {
    const parts = datetimeParts(new Date(value), timezone);
    if (!parts) return undefined;
    const [year, month, day, hour, minute] = parts;
    return `${year.toString().padStart(4, "0")}-${month.toString().padStart(2, "0")}-${day
        .toString()
        .padStart(2, "0")}T${hour.toString().padStart(2, "0")}:${minute.toString().padStart(2, "0")}`;
};
export const inputDateInTimezone = (value: string, timezone: string, original?: string): Date | undefined => {
    if (original && localInputValue(original, timezone) === value) {
        const date = new Date(original);
        if (Number.isFinite(date.getTime())) return date;
    }
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
    if (!match) return undefined;
    const expected = match.slice(1).map((part, index) => Number(part ?? (index === 5 ? 0 : NaN)));
    const [year, month, day, hour, minute, second] = expected;
    const normalized = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
    if (
        !expected.every(Number.isInteger) ||
        normalized.getUTCFullYear() !== year ||
        normalized.getUTCMonth() !== month - 1 ||
        normalized.getUTCDate() !== day ||
        normalized.getUTCHours() !== hour ||
        normalized.getUTCMinutes() !== minute ||
        normalized.getUTCSeconds() !== second
    )
        return undefined;
    const wallTime = normalized.getTime();
    const offsets = new Set<number>();
    for (let hours = -48; hours <= 48; hours += 6) {
        const sample = new Date(wallTime + hours * 60 * 60 * 1000),
            parts = datetimeParts(sample, timezone);
        if (!parts) continue;
        offsets.add(Date.UTC(parts[0], parts[1] - 1, parts[2], parts[3], parts[4], parts[5]) - sample.getTime());
    }
    const candidates = [...offsets]
        .map((offset) => new Date(wallTime - offset))
        .filter((candidate) => {
            const parts = datetimeParts(candidate, timezone);
            return parts?.every((part, index) => part === expected[index]);
        })
        .sort((a, b) => a.getTime() - b.getTime());
    return candidates[0];
};

export function Calendar({ client = DEFAULT_CLIENT, today = DEFAULT_DATE, initialView = "Week" }: Props): ReactElement {
    const [view, setView] = useState<View>(initialView),
        [cursor, setCursor] = useState(today);
    const [events, setEvents] = useState<CalendarEvent[]>([]),
        [types, setTypes] = useState<EventType[]>([]);
    const [calendar, setCalendar] = useState<CalendarRecord>(),
        [availability, setAvailability] = useState<Availability>({});
    const [links, setLinks] = useState<ExternalLink[]>([]),
        [panel, setPanel] = useState<"availability" | "sync" | "event" | null>(null);
    const [selected, setSelected] = useState<CalendarEvent>(),
        [busy, setBusy] = useState(true),
        [actionBusy, setActionBusy] = useState(false);
    const [error, setError] = useState(""),
        [webAccessDisabled, setWebAccessDisabled] = useState(false);
    const [booking, setBooking] = useState(false),
        [step, setStep] = useState(1),
        [type, setType] = useState<EventType>();
    const [slots, setSlots] = useState<Slot[]>([]),
        [slot, setSlot] = useState<Slot>(),
        [slotBusy, setSlotBusy] = useState(false),
        [confirmed, setConfirmed] = useState("");
    const timezone = resolvedTimezone();
    const fail = (cause: unknown): void => {
        setError(message(cause));
        if (cause instanceof ApiError && cause.status === 403) setWebAccessDisabled(true);
    };
    async function load(): Promise<void> {
        setBusy(true);
        setError("");
        try {
            const [nextEvents, bookings, nextTypes, calendars] = await Promise.all([
                client.events(),
                client.bookings(),
                client.eventTypes(),
                client.calendars(),
            ]);
            setEvents([...nextEvents, ...bookings]);
            setTypes(nextTypes);
            setCalendar(calendars[0]);
            if (calendars[0]) setAvailability(await client.availability(calendars[0].id));
        } catch (cause) {
            fail(cause);
        } finally {
            setBusy(false);
        }
    }
    useEffect(() => {
        let active = true;
        void Promise.all([client.events(), client.bookings(), client.eventTypes(), client.calendars()])
            .then(async ([e, b, t, c]) => {
                if (!active) return;
                setEvents([...e, ...b]);
                setTypes(t);
                setCalendar(c[0]);
                if (c[0]) setAvailability(await client.availability(c[0].id));
            })
            .catch((cause) => {
                if (active) fail(cause);
            })
            .finally(() => {
                if (active) setBusy(false);
            });
        return () => {
            active = false;
        };
    }, [client]);
    const month = useMemo(
        () => cursor.toLocaleDateString("en", { month: "long", year: "numeric", timeZone: timezone }),
        [cursor, timezone],
    );
    const visible = events.filter((item) => {
        const date = inTimezone(new Date(item.start_utc), timezone),
            period = inTimezone(cursor, timezone);
        return date.month === period.month && date.year === period.year;
    });
    async function chooseType(next: EventType): Promise<void> {
        setType(next);
        setStep(2);
        setSlotBusy(true);
        setSlots([]);
        setError("");
        try {
            const period = inTimezone(cursor, timezone);
            setSlots(
                (
                    await client.slots(
                        next.slug,
                        new Date(Date.UTC(period.year, period.month - 1, 1)),
                        new Date(Date.UTC(period.year, period.month, 1)),
                        timezone,
                    )
                ).slots,
            );
        } catch (cause) {
            fail(cause);
        } finally {
            setSlotBusy(false);
        }
    }
    async function book(event: FormEvent<HTMLFormElement>): Promise<void> {
        event.preventDefault();
        if (!type || !slot) return;
        const data = new FormData(event.currentTarget);
        setActionBusy(true);
        setError("");
        try {
            const result = await client.book({
                event_type_slug: type.slug,
                start_utc: slot.start_utc,
                end_utc: slot.end_utc,
                timezone,
                attendee: { name: data.get("name"), email: data.get("email") },
                notes: data.get("notes"),
            });
            setConfirmed(result.booking_ref);
            await load();
        } catch (cause) {
            fail(cause);
        } finally {
            setActionBusy(false);
        }
    }
    async function loadLinks(): Promise<void> {
        setPanel("sync");
        setActionBusy(true);
        setError("");
        try {
            setLinks(await client.externalLinks());
            setWebAccessDisabled(false);
        } catch (cause) {
            fail(cause);
        } finally {
            setActionBusy(false);
        }
    }
    async function sync(id: string): Promise<void> {
        setActionBusy(true);
        setError("");
        try {
            const item = await client.syncExternalLink(id);
            setLinks((all) => all.map((link) => (link.id === id ? item : link)));
        } catch (cause) {
            fail(cause);
        } finally {
            setActionBusy(false);
        }
    }
    async function saveEvent(event: FormEvent<HTMLFormElement>): Promise<void> {
        event.preventDefault();
        const data = new FormData(event.currentTarget),
            start =
                typeof data.get("start") === "string"
                    ? inputDateInTimezone(data.get("start") as string, timezone, selected?.start_utc)
                    : undefined,
            end =
                typeof data.get("end") === "string"
                    ? inputDateInTimezone(data.get("end") as string, timezone, selected?.end_utc)
                    : undefined;
        if (!start || !end || end <= start) {
            setError("Enter valid start and end times, with the end after the start.");
            return;
        }
        setActionBusy(true);
        setError("");
        try {
            const body = { title: data.get("title"), start_utc: start.toISOString(), end_utc: end.toISOString() };
            if (selected?.id) await client.updateEvent(selected.id, body);
            else await client.createEvent(body);
            setPanel(null);
            setSelected(undefined);
            await load();
        } catch (cause) {
            fail(cause);
        } finally {
            setActionBusy(false);
        }
    }
    async function saveAvailability(event: FormEvent<HTMLFormElement>): Promise<void> {
        event.preventDefault();
        if (!calendar) return;
        const data = new FormData(event.currentTarget);
        const weekly = Object.fromEntries(
            ["monday", "tuesday", "wednesday", "thursday", "friday"].map((day) => [
                day,
                data.get(`${day}-on`)
                    ? [
                          {
                              start:
                                  typeof data.get(`${day}-start`) === "string"
                                      ? (data.get(`${day}-start`) as string)
                                      : "",
                              end: typeof data.get(`${day}-end`) === "string" ? (data.get(`${day}-end`) as string) : "",
                          },
                      ]
                    : [],
            ]),
        );
        setActionBusy(true);
        setError("");
        try {
            setAvailability(await client.updateAvailability(calendar.id, { timezone, weekly }));
        } catch (cause) {
            fail(cause);
        } finally {
            setActionBusy(false);
        }
    }
    async function bookingAction(action: "reschedule" | "cancel"): Promise<void> {
        if (!selected?.booking_ref) return;
        setActionBusy(true);
        setError("");
        try {
            await client.bookingAction(
                selected.booking_ref,
                action,
                action === "reschedule" ? { start_utc: selected.start_utc } : {},
            );
            setPanel(null);
            setSelected(undefined);
            await load();
        } catch (cause) {
            fail(cause);
        } finally {
            setActionBusy(false);
        }
    }
    async function download(ref: string): Promise<void> {
        setError("");
        try {
            const url = URL.createObjectURL(await client.bookingIcs(ref));
            const anchor = document.createElement("a");
            anchor.href = url;
            anchor.download = `${ref}.ics`;
            anchor.click();
            URL.revokeObjectURL(url);
        } catch (cause) {
            fail(cause);
        }
    }
    function move(amount: number): void {
        const date = new Date(cursor);
        date.setMonth(date.getMonth() + amount);
        setCursor(date);
    }
    const errorBox = error && (
        <div className="wc__notice wc__error" role="alert">
            {error}
        </div>
    );
    const openEvent = (item: CalendarEvent): void => {
        setSelected(item);
        setPanel("event");
        setError("");
    };
    return (
        <section className="wc" aria-label="Workspace Calendar">
            <header className="wc__header">
                <div>
                    <p className="wc__eyebrow">Workspace · Calendar</p>
                    <h1>{month}</h1>
                </div>
                <div className="wc__actions">
                    <button
                        type="button"
                        onClick={() => {
                            setBooking(true);
                            setStep(1);
                            setConfirmed("");
                            setError("");
                        }}
                    >
                        + New event
                    </button>
                    <button
                        type="button"
                        onClick={() => {
                            setSelected(undefined);
                            setPanel("event");
                        }}
                    >
                        Quick create
                    </button>
                    <button type="button" onClick={() => setPanel("availability")}>
                        Availability
                    </button>
                    <button type="button" onClick={() => void loadLinks()}>
                        External sync
                    </button>
                </div>
            </header>
            <div className="wc__toolbar">
                <div className="wc__segmented" aria-label="Calendar view">
                    {(["Agenda", "Week", "Month"] as const).map((item) => (
                        <button type="button" aria-pressed={view === item} onClick={() => setView(item)} key={item}>
                            {item}
                        </button>
                    ))}
                </div>
                <div className="wc__nav">
                    <button type="button" aria-label="Previous month" onClick={() => move(-1)}>
                        ‹
                    </button>
                    <button type="button" onClick={() => setCursor(today)}>
                        Today
                    </button>
                    <button type="button" aria-label="Next month" onClick={() => move(1)}>
                        ›
                    </button>
                </div>
                <span className="wc__timezone">{timezone}</span>
            </div>
            {errorBox}
            {busy ? (
                <div className="wc__loading" role="status">
                    Loading calendar…
                </div>
            ) : !visible.length ? (
                <div className="wc__empty">No events in this period.</div>
            ) : view === "Agenda" ? (
                <div className="wc__agenda">
                    {visible.map((item) => (
                        <button
                            type="button"
                            className={`wc__event wc__event--${item.status || "confirmed"}`}
                            onClick={() => openEvent(item)}
                            key={item.id}
                        >
                            <time>
                                {new Date(item.start_utc).toLocaleTimeString("en-GB", {
                                    hour: "2-digit",
                                    minute: "2-digit",
                                    timeZone: timezone,
                                })}
                            </time>
                            <span>
                                <strong>{item.title}</strong>
                                <small>{item.source || "Workspace calendar"}</small>
                            </span>
                            <b className="wc__badge">{item.status || "confirmed"}</b>
                        </button>
                    ))}
                </div>
            ) : (
                <div className={`wc__grid wc__grid--${view.toLowerCase()}`}>
                    <div className="wc__days">
                        {(view === "Week"
                            ? ["Mon 30", "Tue 1", "Wed 2", "Thu 3", "Fri 4"]
                            : ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
                        ).map((day) => (
                            <b key={day}>{day}</b>
                        ))}
                    </div>
                    {visible.map((item, index) => (
                        <button
                            type="button"
                            className={`wc__event-block wc__event-block--${item.status || "confirmed"}`}
                            style={{ gridColumn: (index % (view === "Week" ? 5 : 7)) + 1, gridRow: 2 + index }}
                            onClick={() => openEvent(item)}
                            key={item.id}
                        >
                            <b>{item.title}</b>
                            <span>
                                {new Date(item.start_utc).toLocaleTimeString("en-GB", {
                                    hour: "2-digit",
                                    minute: "2-digit",
                                    timeZone: timezone,
                                })}
                            </span>
                        </button>
                    ))}
                </div>
            )}
            <footer className="wc__footer">
                <span>
                    <i /> Confirmed
                </span>
                <span>
                    <i /> Pending
                </span>
                <span>
                    <i /> Synced busy
                </span>
                <small>All dates shown in {timezone}</small>
            </footer>
            {panel && (
                <aside
                    className="wc__drawer"
                    role="dialog"
                    aria-modal="true"
                    aria-label={
                        panel === "sync"
                            ? "External sync"
                            : panel === "event"
                              ? "Event details"
                              : "Availability and event types"
                    }
                >
                    <button type="button" className="wc__close" aria-label="Close" onClick={() => setPanel(null)}>
                        ×
                    </button>
                    {errorBox}
                    {panel === "sync" ? (
                        <>
                            <h2>External sync</h2>
                            {webAccessDisabled ? (
                                <div className="wc__notice">
                                    <strong>WebAccess is disabled</strong>
                                    <p>External calendar sync is unavailable for this workspace.</p>
                                </div>
                            ) : actionBusy && !links.length ? (
                                <p role="status">Loading connections…</p>
                            ) : !links.length ? (
                                <p>No external calendars connected.</p>
                            ) : (
                                links.map((link) => (
                                    <article className="wc__connector" key={link.id}>
                                        <div>
                                            <strong>{link.name || link.provider}</strong>
                                            <span>
                                                {link.last_synced_at
                                                    ? `Last synced ${new Date(link.last_synced_at).toLocaleString()}`
                                                    : "Never synced"}
                                            </span>
                                        </div>
                                        <button type="button" disabled={actionBusy} onClick={() => void sync(link.id)}>
                                            {actionBusy ? "Syncing…" : "Sync now"}
                                        </button>
                                    </article>
                                ))
                            )}
                        </>
                    ) : panel === "availability" ? (
                        <form onSubmit={saveAvailability}>
                            <h2>Availability & event types</h2>
                            {!calendar ? (
                                <p>No calendar is configured.</p>
                            ) : (
                                ["monday", "tuesday", "wednesday", "thursday", "friday"].map((day) => {
                                    const hours = availability.weekly?.[day]?.[0];
                                    return (
                                        <label className="wc__day" key={day}>
                                            <input type="checkbox" name={`${day}-on`} defaultChecked={Boolean(hours)} />
                                            <span>{day}</span>
                                            <input
                                                type="time"
                                                aria-label={`${day} start`}
                                                name={`${day}-start`}
                                                defaultValue={hours?.start || "09:00"}
                                            />
                                            <input
                                                type="time"
                                                aria-label={`${day} end`}
                                                name={`${day}-end`}
                                                defaultValue={hours?.end || "17:00"}
                                            />
                                        </label>
                                    );
                                })
                            )}
                            {calendar && (
                                <button type="submit" className="wc__primary" disabled={actionBusy}>
                                    Save availability
                                </button>
                            )}
                            <h3>Event types</h3>
                            {types.map((item) => (
                                <p key={item.id}>
                                    {item.title} · {item.duration_minutes} min
                                </p>
                            ))}
                        </form>
                    ) : (
                        <form onSubmit={saveEvent}>
                            <h2>{selected ? selected.title : "New calendar event"}</h2>
                            <label>
                                Title
                                <input name="title" defaultValue={selected?.title} required />
                            </label>
                            <label>
                                Start
                                <input
                                    name="start"
                                    type="datetime-local"
                                    defaultValue={selected ? (localInputValue(selected.start_utc, timezone) ?? "") : ""}
                                    required
                                />
                            </label>
                            <label>
                                End
                                <input
                                    name="end"
                                    type="datetime-local"
                                    defaultValue={selected ? (localInputValue(selected.end_utc, timezone) ?? "") : ""}
                                    required
                                />
                            </label>
                            <button type="submit" className="wc__primary" disabled={actionBusy}>
                                {selected ? "Save event" : "Create event"}
                            </button>
                            {selected?.booking_ref && (
                                <div className="wc__form-row">
                                    <button type="button" onClick={() => void bookingAction("reschedule")}>
                                        Reschedule
                                    </button>
                                    <button type="button" onClick={() => void bookingAction("cancel")}>
                                        Cancel
                                    </button>
                                    <button type="button" onClick={() => void download(selected.booking_ref!)}>
                                        Download .ics
                                    </button>
                                </div>
                            )}
                        </form>
                    )}
                </aside>
            )}
            {booking && (
                <div className="wc__modal-backdrop">
                    <aside className="wc__booking" role="dialog" aria-modal="true" aria-label="Book an event">
                        <button
                            type="button"
                            className="wc__close"
                            aria-label="Close booking"
                            onClick={() => setBooking(false)}
                        >
                            ×
                        </button>
                        <p className="wc__eyebrow">In-app booking · Step {confirmed ? 3 : step} of 3</p>
                        {errorBox}
                        {confirmed ? (
                            <div className="wc__confirmation">
                                <span>✓</span>
                                <h2>Booking confirmed</h2>
                                <p>Reference {confirmed}</p>
                                <button type="button" onClick={() => void download(confirmed)}>
                                    Download .ics
                                </button>
                            </div>
                        ) : step === 1 ? (
                            <>
                                <h2>Choose an event type</h2>
                                {busy ? (
                                    <p>Loading event types…</p>
                                ) : types.length ? (
                                    types.map((item) => (
                                        <button
                                            type="button"
                                            className="wc__type"
                                            onClick={() => void chooseType(item)}
                                            key={item.id}
                                        >
                                            <strong>{item.title}</strong>
                                            <span>
                                                {item.duration_minutes} min · {item.host || "Workspace"}
                                            </span>
                                        </button>
                                    ))
                                ) : (
                                    <p>No event types available.</p>
                                )}
                            </>
                        ) : step === 2 ? (
                            <>
                                <h2>Choose a time</h2>
                                {slotBusy ? (
                                    <p role="status">Loading available times…</p>
                                ) : slots.length ? (
                                    <div className="wc__slot-grid">
                                        {slots.map((item) => (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setSlot(item);
                                                    setStep(3);
                                                }}
                                                key={item.start_utc}
                                            >
                                                {new Date(item.start_utc).toLocaleTimeString("en-GB", {
                                                    hour: "2-digit",
                                                    minute: "2-digit",
                                                    timeZone: timezone,
                                                })}
                                            </button>
                                        ))}
                                    </div>
                                ) : (
                                    <p>No available times.</p>
                                )}
                            </>
                        ) : (
                            <form onSubmit={book}>
                                <h2>Your details</h2>
                                <label>
                                    Name
                                    <input name="name" required />
                                </label>
                                <label>
                                    Email
                                    <input name="email" type="email" required />
                                </label>
                                <label>
                                    Notes
                                    <textarea name="notes" />
                                </label>
                                <button type="submit" className="wc__primary" disabled={actionBusy}>
                                    {actionBusy ? "Booking…" : "Confirm booking"}
                                </button>
                            </form>
                        )}
                    </aside>
                </div>
            )}
        </section>
    );
}
