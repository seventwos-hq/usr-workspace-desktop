/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

const MAX_THEME_BYTES = 64 * 1024;
const THEME_COLOUR_KEYS = new Set(["background", "surface", "text", "mutedText", "primary", "secondary"]);
const OFL_FONTS = new Set(["Inter", "Noto Sans", "Noto Sans Mono", "Source Sans 3"]);

export const STOCK_THEME = Object.freeze({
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
    icons: Object.freeze({ app: "app", settings: "settings", lock: "lock" }),
    dataviz: Object.freeze({ series: Object.freeze(["#2457A6", "#B45309", "#6D28D9", "#047857"]) }),
});

export interface ThemeV1 {
    schemaVersion: 1;
    name: string;
    colours: Record<string, string>;
    fonts: { body: string; heading: string };
    icons: Record<string, "app" | "settings" | "shield" | "lock" | "user">;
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
        if (
            !THEME_COLOUR_KEYS.has(key) ||
            !noActiveContent(key) ||
            typeof colour !== "string" ||
            !rgb(colour)
        )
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
        Object.keys(input.icons).length > 16 ||
        !Object.entries(input.icons).every(
            ([slot, icon]) =>
                ["app", "settings", "shield", "lock", "user"].includes(slot) &&
                typeof icon === "string" &&
                noActiveContent(icon) &&
                ["app", "settings", "shield", "lock", "user"].includes(icon),
        )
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
        dataviz: dataviz ?? { ...STOCK_THEME.dataviz, series: [...STOCK_THEME.dataviz.series] },
    };
}
