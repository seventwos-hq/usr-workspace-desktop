/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

const MAX_THEME_BYTES = 64 * 1024;
const THEME_COLOUR_KEYS = new Set(["background", "surface", "text", "mutedText", "primary", "secondary"]);
const OFL_FONTS = new Set(["Inter", "Noto Sans", "Noto Sans Mono", "Source Sans 3"]);
export const ICON_SLOTS = Object.freeze([
    "brand",
    "search",
    "compose",
    "send",
    "notifications",
    "settings",
    "space",
    "room",
] as const);
export type IconSlot = (typeof ICON_SLOTS)[number];
export interface ThemeIcon {
    viewBox: readonly [number, number, number, number];
    paths: readonly { d: string; fillRule?: "nonzero" | "evenodd" }[];
}
const MAX_ICON_PATHS = 32;
const MAX_PATH_DATA = 2048;

function stockIcon(viewBox: readonly [number, number, number, number], d: string): ThemeIcon {
    return { viewBox, paths: [{ d }] };
}

function isThemeIcon(value: unknown): value is ThemeIcon {
    if (!isRecord(value) || !exactKeys(value, ["viewBox", "paths"])) return false;
    if (
        !Array.isArray(value.viewBox) ||
        value.viewBox.length !== 4 ||
        !value.viewBox.every((x) => Number.isFinite(x) && Math.abs(x) <= 4096) ||
        value.viewBox[2] <= 0 ||
        value.viewBox[3] <= 0
    )
        return false;
    return (
        Array.isArray(value.paths) &&
        value.paths.length >= 1 &&
        value.paths.length <= MAX_ICON_PATHS &&
        value.paths.every(
            (path) =>
                isRecord(path) &&
                Object.keys(path).every((key) => ["d", "fillRule"].includes(key)) &&
                typeof path.d === "string" &&
                path.d.length >= 1 &&
                path.d.length <= MAX_PATH_DATA &&
                noActiveContent(path.d) &&
                /^[MmLlHhVvCcSsQqTtAaZzEe0-9.,+\-\s]+$/.test(path.d) &&
                (path.fillRule === undefined || path.fillRule === "nonzero" || path.fillRule === "evenodd"),
        )
    );
}

export const STOCK_THEME: Readonly<ThemeV1> = Object.freeze({
    schemaVersion: 1,
    name: "Seventwos stock",
    colours: Object.freeze({
        background: "#FFFFFF",
        surface: "#F5F7FA",
        text: "#111827",
        mutedText: "#374151",
        primary: "#2457A6",
        secondary: "#6D28D9",
    }),
    fonts: Object.freeze({ body: "Inter", heading: "Inter" }),
    icons: Object.freeze({
        brand: stockIcon([0, 0, 24, 24], "M4 3h16v18H4z"),
        search: stockIcon([0, 0, 24, 24], "M10.5 3a7.5 7.5 0 1 0 4.7 13.3L21 22l1-1-5.7-5.8A7.5 7.5 0 0 0 10.5 3z"),
        compose: stockIcon([0, 0, 24, 24], "M4 4h16v3H7v13H4z M12 16v4h4z"),
        send: stockIcon([0, 0, 24, 24], "M2 3l20 9-20 9 3-8 12-1-12-1z"),
        notifications: stockIcon([0, 0, 24, 24], "M12 2a6 6 0 0 0-6 6v5l-2 4h16l-2-4V8a6 6 0 0 0-6-6z M9 20h6z"),
        settings: stockIcon(
            [0, 0, 24, 24],
            "M10 2h4l1 4 4 1 3-3 2 4-3 3v2l3 3-2 4-3-3-4 1-1 4h-4l-1-4-4-1-3 3-2-4 3-3v-2L0 8l2-4 3 3 4-1z",
        ),
        space: stockIcon([0, 0, 24, 24], "M2 2h8v8H2z M14 2h8v8h-8z M2 14h8v8H2z M14 14h8v8h-8z"),
        room: stockIcon([0, 0, 24, 24], "M3 3h18v14H9l-6 5z"),
    }),
    dataviz: Object.freeze({ series: Object.freeze(["#2457A6", "#B45309", "#6D28D9", "#047857"]) }),
});

export interface ThemeV1 {
    schemaVersion: 1;
    name: string;
    colours: Record<string, string>;
    fonts: { body: string; heading: string };
    icons: Partial<Record<IconSlot, ThemeIcon>>;
    dataviz?: { series: readonly string[] };
}

export interface ThemeEnvelope {
    keyId: string;
    payloadBytes: string;
    signature: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
    const keys = Object.keys(value);
    return keys.every((key) => allowed.includes(key)) && allowed.every((key) => Object.hasOwn(value, key));
}

function decodeBase64(value: unknown, maxLength: number): Buffer | undefined {
    if (typeof value !== "string" || value.length > maxLength || value.length % 4 !== 0) return;
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return;
    const decoded = Buffer.from(value, "base64");
    return decoded.toString("base64") === value ? decoded : undefined;
}

export function decodePayloadBytes(envelope: ThemeEnvelope): Buffer {
    const payload = decodeBase64(envelope.payloadBytes, MAX_THEME_BYTES * 2);
    if (!payload || payload.length === 0 || payload.length > MAX_THEME_BYTES)
        throw new Error("Invalid theme payload bytes");
    return payload;
}

export function parseEnvelope(input: unknown): ThemeEnvelope {
    if (!isRecord(input) || !exactKeys(input, ["keyId", "payloadBytes", "signature"]))
        throw new Error("Invalid envelope");
    if (typeof input.keyId !== "string" || input.keyId.length < 1 || input.keyId.length > 64)
        throw new Error("Invalid key ID");
    decodePayloadBytes(input as unknown as ThemeEnvelope);
    const signature = decodeBase64(input.signature, 100);
    if (!signature || signature.length !== 64) throw new Error("Invalid signature");
    return input as unknown as ThemeEnvelope;
}

function rgb(hex: string): [number, number, number] | undefined {
    if (!/^#[0-9A-Fa-f]{6}$/.test(hex)) return;
    return [0, 2, 4].map((offset) => Number.parseInt(hex.slice(1 + offset, 3 + offset), 16)) as [
        number,
        number,
        number,
    ];
}

function luminance(hex: string): number {
    const channels = rgb(hex);
    if (!channels) throw new Error("Invalid colour");
    const linear = channels.map((channel) => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

export function contrastRatio(a: string, b: string): number {
    const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (lighter + 0.05) / (darker + 0.05);
}

function cvdDistinct(series: string[]): boolean {
    const colours = series.map(rgb).filter((x): x is [number, number, number] => Boolean(x));
    if (colours.length !== series.length) return false;
    return colours.every((a, i) =>
        colours.slice(i + 1).every((b) => {
            const distance = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
            const redGreen = Math.hypot(a[0] - a[1] - (b[0] - b[1]));
            return distance >= 100 && redGreen >= 24;
        }),
    );
}

function noActiveContent(value: unknown): boolean {
    if (typeof value !== "string") return true;
    return !/(?:https?:|data:|javascript:|<\/?(?:script|style|iframe|object|html|body|svg|a)\b|\bon\w+\s*=|[{}]|\burl\s*\()/i.test(
        value,
    );
}

export function parseTheme(input: unknown): ThemeV1 {
    if (
        !isRecord(input) ||
        !exactKeys(input, [
            "schemaVersion",
            "name",
            "colours",
            "fonts",
            "icons",
            ...(input.dataviz === undefined ? [] : ["dataviz"]),
        ])
    )
        throw new Error("Invalid theme shape");
    if (
        input.schemaVersion !== 1 ||
        typeof input.name !== "string" ||
        input.name.length < 1 ||
        input.name.length > 80 ||
        !noActiveContent(input.name) ||
        !/^[A-Za-z0-9 _.-]+$/.test(input.name)
    )
        throw new Error("Invalid theme metadata");
    if (!isRecord(input.colours) || Object.keys(input.colours).length < 1 || Object.keys(input.colours).length > 16)
        throw new Error("Invalid colours");
    for (const [key, colour] of Object.entries(input.colours)) {
        if (!THEME_COLOUR_KEYS.has(key) || !noActiveContent(key) || typeof colour !== "string" || !rgb(colour))
            throw new Error("Unsafe colour");
    }
    const background = input.colours.background;
    const text = input.colours.text;
    if (typeof background !== "string" || typeof text !== "string" || contrastRatio(background, text) < 4.5)
        throw new Error("Text contrast too low");
    if (
        !isRecord(input.fonts) ||
        !exactKeys(input.fonts, ["body", "heading"]) ||
        !Object.values(input.fonts).every((font) => typeof font === "string" && OFL_FONTS.has(font))
    )
        throw new Error("Fonts must be bounded OFL families");
    if (
        !isRecord(input.icons) ||
        Object.keys(input.icons).length < 1 ||
        Object.keys(input.icons).length > ICON_SLOTS.length ||
        !Object.entries(input.icons).every(([slot, icon]) => ICON_SLOTS.includes(slot as IconSlot) && isThemeIcon(icon))
    )
        throw new Error("Invalid icon slots");

    let dataviz: ThemeV1["dataviz"];
    if (input.dataviz !== undefined) {
        if (
            !isRecord(input.dataviz) ||
            !exactKeys(input.dataviz, ["series"]) ||
            !Array.isArray(input.dataviz.series) ||
            input.dataviz.series.length < 4 ||
            input.dataviz.series.length > 8 ||
            !input.dataviz.series.every((x) => typeof x === "string" && rgb(x))
        )
            throw new Error("Invalid dataviz series");
        if (
            !cvdDistinct(input.dataviz.series) ||
            !input.dataviz.series.every((colour) => contrastRatio(background, colour) >= 3)
        )
            throw new Error("Dataviz series is inaccessible");
        dataviz = { series: [...input.dataviz.series] as string[] };
    }

    return {
        schemaVersion: 1,
        name: input.name,
        colours: { ...(input.colours as Record<string, string>) },
        fonts: { body: input.fonts.body as string, heading: input.fonts.heading as string },
        icons: { ...(input.icons as ThemeV1["icons"]) },
        dataviz: dataviz ?? { series: [...STOCK_THEME.dataviz!.series] },
    };
}
