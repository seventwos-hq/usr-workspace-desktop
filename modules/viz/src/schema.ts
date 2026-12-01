/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

export const VIZ_TYPE = "com.seventwos.viz";
export const MAX_ROWS = 2000,
    MAX_COLUMNS = 32,
    MAX_CELLS = 64000,
    MAX_STRING_CHARS = 512,
    MAX_BYTES = 512000;
export const KINDS = ["bar", "line", "area", "stacked", "pie", "scatter", "heatmap", "table", "kpi"] as const;
export type VizKind = (typeof KINDS)[number];
export type Scalar = string | number | boolean | null;
export interface VizBlock {
    type: typeof VIZ_TYPE;
    version: 1;
    kind: VizKind;
    title?: string;
    description?: string;
    columns: string[];
    rows: Scalar[][];
}
export class VizValidationError extends Error {}
function plain(value: unknown): value is string {
    if (typeof value !== "string" || [...value].length > MAX_STRING_CHARS) return false;
    const trimmed = value.trimStart();
    const signedNonNumber =
        (trimmed.startsWith("+") || trimmed.startsWith("-")) && !/^[+-]\d+(?:\.\d+)?%?$/.test(trimmed);
    if (trimmed.startsWith("=") || trimmed.startsWith("@") || signedNonNumber) return false;
    const lower = value.toLowerCase();
    if (
        [...value].some(
            (c) =>
                // oxlint-disable-next-line no-control-regex -- parity with Rust char::is_control()
                /[\u0000-\u001f\u007f-\u009f]/u.test(c) ||
                /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/u.test(c),
        )
    )
        return false;
    if (/[<>]/.test(value) || /&[a-z0-9#x]+;/iu.test(value)) return false;
    const hasScheme = lower.split(/\s+/u).some((word) => {
        const colon = word.indexOf(":");
        return (
            colon >= 0 &&
            ["http", "https", "ftp", "file", "data", "javascript", "vbscript", "mailto"].includes(word.slice(0, colon))
        );
    });
    return (
        !hasScheme &&
        !lower.includes("//") &&
        !lower.includes("www.") &&
        !["onerror=", "onclick=", "eval(", "${", "{{"].some((x) => lower.includes(x))
    );
}
export function parseViz(value: unknown): VizBlock {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new VizValidationError("Invalid block");
    const b = value as Record<string, unknown>,
        keys = ["type", "version", "kind", "title", "description", "columns", "rows"].filter((k) => k in b);
    if (
        !Object.keys(b).every((k) => keys.includes(k)) ||
        !["type", "version", "kind", "columns", "rows"].every((k) => Object.hasOwn(b, k))
    )
        throw new VizValidationError("Unknown field");
    if (b.type !== VIZ_TYPE || b.version !== 1 || !KINDS.includes(b.kind as VizKind))
        throw new VizValidationError("Unsupported block");
    if (!Array.isArray(b.columns) || !b.columns.length || b.columns.length > MAX_COLUMNS || !b.columns.every(plain))
        throw new VizValidationError("Invalid columns");
    if ((b.title !== undefined && !plain(b.title)) || (b.description !== undefined && !plain(b.description)))
        throw new VizValidationError("Invalid text");
    if (!Array.isArray(b.rows) || b.rows.length > MAX_ROWS || b.rows.length * b.columns.length > MAX_CELLS)
        throw new VizValidationError("Too much data");
    for (const row of b.rows)
        if (
            !Array.isArray(row) ||
            row.length !== b.columns.length ||
            row.some(
                (cell) =>
                    !(["string", "number", "boolean"].includes(typeof cell) || cell === null) ||
                    (typeof cell === "string" && !plain(cell)) ||
                    (typeof cell === "number" && !Number.isFinite(cell)),
            )
        )
            throw new VizValidationError("Invalid cell");
    if (new TextEncoder().encode(JSON.stringify(value)).length > MAX_BYTES)
        throw new VizValidationError("Block too large");
    return value as VizBlock;
}
export function parseVizMessage(value: unknown): VizBlock | undefined {
    if (typeof value !== "string") return;
    const text = value.trim();
    if (!text.startsWith("{")) return;
    try {
        const parsed = JSON.parse(text);
        return parsed?.type === VIZ_TYPE ? parseViz(parsed) : undefined;
    } catch (error) {
        if (text.includes(VIZ_TYPE)) throw error;
        return;
    }
}
