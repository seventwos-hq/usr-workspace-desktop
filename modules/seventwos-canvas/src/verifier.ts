/*
Copyright 2026 Seventwos.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import {
    S2DL_APPROVED_KEY_ID,
    S2DL_CONTRACT,
    S2DL_DESIGN_LANGUAGE_VERSION,
    S2DL_ENVELOPE_VERSION,
    S2DL_MAX_ENVELOPE_BYTES,
    S2DL_SIGNATURE_ALGORITHM,
    S2DL_SIGNING_DOMAIN,
    type S2dlThemePayload,
} from "./theme-contract";

export type S2dlVerificationErrorCode =
    | "oversize"
    | "invalid-encoding"
    | "invalid-json"
    | "duplicate-field"
    | "envelope-shape"
    | "unsupported-contract"
    | "unsupported-version"
    | "unsupported-algorithm"
    | "untrusted-key"
    | "invalid-key"
    | "invalid-payload-shape"
    | "invalid-signature"
    | "crypto-unavailable";

export interface S2dlVerificationError {
    ok: false;
    status: "invalid";
    code: S2dlVerificationErrorCode;
    message: string;
}

export interface S2dlVerificationSuccess {
    ok: true;
    status: "verified";
    payload: S2dlThemePayload;
    keyId: typeof S2DL_APPROVED_KEY_ID;
    signature: string;
    rawText: string;
}

export type S2dlVerificationResult = S2dlVerificationError | S2dlVerificationSuccess;

export interface S2dlVerificationOptions {
    trustedKeys: Readonly<Record<string, string>>;
    maxBytes?: number;
}

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

const ENVELOPE_FIELDS = ["algorithm", "contract", "keyId", "payload", "signature", "version"];
const PAYLOAD_FIELDS = [
    "colors",
    "contract",
    "dataviz",
    "design_language_version",
    "fonts",
    "icons",
    "mode",
    "surfaces",
    "system",
    "version",
];
const COLOR_FIELDS = ["blue", "cyan", "danger", "success", "warning"];
const SURFACE_FIELDS = ["background", "muted", "surface", "text"];
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const HEX_PATTERN = /^[0-9a-f]{64}$/i;

function failure(code: S2dlVerificationErrorCode, message: string): S2dlVerificationError {
    return { ok: false, status: "invalid", code, message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactFields(value: Record<string, unknown>, fields: readonly string[]): boolean {
    const actual = Object.keys(value).sort();
    const expected = [...fields].sort();
    return actual.length === expected.length && actual.every((field, index) => field === expected[index]);
}

interface ParsedDecimal {
    end: number;
    number: number;
}

function parseDecimal(value: string, start: number): ParsedDecimal | null {
    let index = start;
    let integerDigits = 0;
    while (index < value.length && value.charCodeAt(index) >= 48 && value.charCodeAt(index) <= 57) {
        index++;
        integerDigits++;
    }

    let fractionalDigits = 0;
    const hasDecimalPoint = value.charCodeAt(index) === 46;
    if (hasDecimalPoint) {
        index++;
        while (index < value.length && value.charCodeAt(index) >= 48 && value.charCodeAt(index) <= 57) {
            index++;
            fractionalDigits++;
        }
        if (fractionalDigits === 0) return null;
    } else if (integerDigits === 0) {
        return null;
    }

    return { end: index, number: Number(value.slice(start, index)) };
}

function isOklch(value: unknown): value is string {
    if (typeof value !== "string" || !value.startsWith("oklch(")) return false;

    const lightness = parseDecimal(value, 6);
    if (!lightness || lightness.number > 1 || value.charCodeAt(lightness.end) !== 32) return false;

    const chroma = parseDecimal(value, lightness.end + 1);
    if (!chroma || chroma.number > 1 || value.charCodeAt(chroma.end) !== 32) return false;

    const hue = parseDecimal(value, chroma.end + 1);
    return hue !== null && hue.number <= 360 && value.charCodeAt(hue.end) === 41 && hue.end === value.length - 1;
}

function isS2dlPayload(value: unknown): value is S2dlThemePayload {
    if (!isRecord(value) || !hasExactFields(value, PAYLOAD_FIELDS)) return false;
    if (
        value.contract !== S2DL_CONTRACT ||
        value.version !== S2DL_ENVELOPE_VERSION ||
        value.design_language_version !== S2DL_DESIGN_LANGUAGE_VERSION ||
        value.system !== "S2DL" ||
        (value.mode !== "light" && value.mode !== "dark")
    ) {
        return false;
    }

    const colors = value.colors;
    const dataviz = value.dataviz;
    const fonts = value.fonts;
    const icons = value.icons;
    const surfaces = value.surfaces;
    if (
        !isRecord(colors) ||
        !hasExactFields(colors, COLOR_FIELDS) ||
        !COLOR_FIELDS.every((field) => isOklch(colors[field])) ||
        !isRecord(surfaces) ||
        !hasExactFields(surfaces, SURFACE_FIELDS) ||
        !SURFACE_FIELDS.every((field) => isOklch(surfaces[field]))
    ) {
        return false;
    }
    if (
        !isRecord(dataviz) ||
        !hasExactFields(dataviz, ["categorical", "grid", "missing", "palette"]) ||
        dataviz.categorical !== "colorblind-safe" ||
        dataviz.grid !== "subtle" ||
        dataviz.missing !== "pattern" ||
        !Array.isArray(dataviz.palette) ||
        dataviz.palette.length !== 5 ||
        !dataviz.palette.every(isOklch)
    ) {
        return false;
    }
    if (
        !isRecord(fonts) ||
        !hasExactFields(fonts, ["attribution", "family", "license"]) ||
        fonts.family !== "Inter" ||
        fonts.license !== "OFL-1.1" ||
        fonts.attribution !== "Inter is designed by Rasmus Andersson, licensed under the SIL Open Font License 1.1."
    ) {
        return false;
    }
    if (
        !isRecord(icons) ||
        !hasExactFields(icons, ["slots"]) ||
        !isRecord(icons.slots) ||
        !hasExactFields(icons.slots, ["brand", "primary_action", "security", "settings", "status_success"]) ||
        icons.slots.brand !== "seventwos" ||
        icons.slots.primary_action !== "arrow-right" ||
        icons.slots.security !== "shield" ||
        icons.slots.settings !== "settings" ||
        icons.slots.status_success !== "check-circle"
    ) {
        return false;
    }
    return true;
}

function scanString(source: string, start: number): { value: string; end: number } {
    let index = start + 1;
    while (index < source.length) {
        if (source[index] === "\\") {
            index += 2;
            continue;
        }
        if (source[index] === '"') {
            const raw = source.slice(start, index + 1);
            return { value: JSON.parse(raw) as string, end: index + 1 };
        }
        index += 1;
    }
    throw new SyntaxError("unterminated JSON string");
}

function assertNoDuplicateFields(source: string): void {
    let nodes = 0;

    const skipWhitespace = (start: number): number => {
        let index = start;
        while (index < source.length && /\s/u.test(source[index])) index += 1;
        return index;
    };

    const scanValue = (start: number, depth: number): number => {
        if (depth > 32) throw new RangeError("JSON nesting exceeds 32 levels");
        if (++nodes > 1024) throw new RangeError("JSON exceeds 1024 nodes");

        let index = skipWhitespace(start);
        if (source[index] === "{") {
            const fields = new Set<string>();
            index = skipWhitespace(index + 1);
            if (source[index] === "}") return index + 1;
            while (index < source.length) {
                const key = scanString(source, index);
                if (fields.has(key.value)) throw new DuplicateJsonFieldError(key.value);
                fields.add(key.value);
                index = skipWhitespace(key.end);
                if (source[index] !== ":") throw new SyntaxError("missing JSON colon");
                index = scanValue(index + 1, depth + 1);
                index = skipWhitespace(index);
                if (source[index] === "}") return index + 1;
                if (source[index] !== ",") throw new SyntaxError("missing JSON comma");
                index = skipWhitespace(index + 1);
            }
        }
        if (source[index] === "[") {
            index = skipWhitespace(index + 1);
            if (source[index] === "]") return index + 1;
            while (index < source.length) {
                index = scanValue(index, depth + 1);
                index = skipWhitespace(index);
                if (source[index] === "]") return index + 1;
                if (source[index] !== ",") throw new SyntaxError("missing JSON comma");
                index = skipWhitespace(index + 1);
            }
        }
        if (source[index] === '"') return scanString(source, index).end;
        while (index < source.length && !/[,\]}]/u.test(source[index])) {
            index += 1;
        }
        return index;
    };

    if (skipWhitespace(scanValue(0, 0)) !== source.length) throw new SyntaxError("trailing JSON data");
}

class DuplicateJsonFieldError extends Error {
    public constructor(public readonly field: string) {
        super(`duplicate JSON field: ${field}`);
    }
}

function compareCodePoints(left: string, right: string): number {
    const leftPoints = Array.from(left, (character) => character.codePointAt(0)!);
    const rightPoints = Array.from(right, (character) => character.codePointAt(0)!);
    const length = Math.min(leftPoints.length, rightPoints.length);
    for (let index = 0; index < length; index += 1) {
        if (leftPoints[index] !== rightPoints[index]) return leftPoints[index] - rightPoints[index];
    }
    return leftPoints.length - rightPoints.length;
}

function canonicalJson(value: JsonValue): string {
    if (value === null || typeof value === "boolean") return JSON.stringify(value);
    if (typeof value === "number") {
        if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
            throw new TypeError("unsupported JSON number");
        }
        return String(value);
    }
    if (typeof value === "string") {
        for (const character of value) {
            const codePoint = character.codePointAt(0)!;
            if (codePoint >= 0xd800 && codePoint <= 0xdfff) throw new TypeError("invalid Unicode scalar");
        }
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
    return `{${Object.keys(value)
        .sort(compareCodePoints)
        .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
        .join(",")}}`;
}

function decodeBase64(
    encoded: string,
    expectedLength: number,
    label: string,
    code: "invalid-key" | "invalid-signature",
): Uint8Array | S2dlVerificationError {
    if (!BASE64_PATTERN.test(encoded)) return failure(code, `${label} is not strict base64`);
    let raw: string;
    try {
        raw = atob(encoded);
    } catch {
        return failure(code, `${label} is not strict base64`);
    }
    if (raw.length !== expectedLength) return failure(code, `${label} must contain ${expectedLength} bytes`);
    return Uint8Array.from(raw, (character) => character.charCodeAt(0));
}

function decodeTrustedKey(encoded: string): Uint8Array | S2dlVerificationError {
    if (HEX_PATTERN.test(encoded)) {
        return Uint8Array.from(encoded.match(/.{2}/g)!, (pair) => Number.parseInt(pair, 16));
    }
    return decodeBase64(encoded, 32, "trusted Ed25519 key", "invalid-key");
}

function decodeSignature(encoded: string): Uint8Array | S2dlVerificationError {
    return decodeBase64(encoded, 64, "Ed25519 signature", "invalid-signature");
}

function toBytes(source: string | Uint8Array): Uint8Array {
    return typeof source === "string" ? new TextEncoder().encode(source) : new Uint8Array(source);
}

function toText(bytes: Uint8Array): string | S2dlVerificationError {
    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        return failure("invalid-encoding", "Envelope is not valid UTF-8");
    }
}

function toBufferSource(bytes: Uint8Array): ArrayBuffer {
    return bytes.slice().buffer;
}

export async function verifyS2dlThemeEnvelope(
    source: string | Uint8Array,
    options: S2dlVerificationOptions,
): Promise<S2dlVerificationResult> {
    const bytes = toBytes(source);
    const maxBytes = options.maxBytes ?? S2DL_MAX_ENVELOPE_BYTES;
    if (bytes.byteLength > maxBytes) {
        return failure("oversize", `Envelope exceeds the ${maxBytes}-byte limit`);
    }
    const decoded = toText(bytes);
    if (typeof decoded !== "string") return decoded;

    let parsed: unknown;
    try {
        parsed = JSON.parse(decoded);
        assertNoDuplicateFields(decoded);
    } catch (error) {
        if (error instanceof DuplicateJsonFieldError) return failure("duplicate-field", error.message);
        return failure("invalid-json", "Envelope is not valid JSON");
    }
    if (!isRecord(parsed) || !hasExactFields(parsed, ENVELOPE_FIELDS)) {
        return failure("envelope-shape", "Envelope fields do not match the v1 contract");
    }
    if (parsed.contract !== S2DL_CONTRACT) {
        return failure("unsupported-contract", "Unsupported theme envelope contract");
    }
    if (parsed.version !== S2DL_ENVELOPE_VERSION || typeof parsed.version !== "number") {
        return failure("unsupported-version", "Unsupported theme envelope version");
    }
    if (parsed.algorithm !== S2DL_SIGNATURE_ALGORITHM) {
        return failure("unsupported-algorithm", "Unsupported theme signature algorithm");
    }
    if (parsed.keyId !== S2DL_APPROVED_KEY_ID) {
        return failure("untrusted-key", "Theme envelope key ID is not approved");
    }
    if (!Object.hasOwn(options.trustedKeys, parsed.keyId)) {
        return failure("untrusted-key", "Theme envelope key ID is not in the runtime trust set");
    }
    if (!isS2dlPayload(parsed.payload)) {
        return failure("invalid-payload-shape", "Theme payload does not match S2DL 0.3");
    }
    if (typeof parsed.signature !== "string") {
        return failure("invalid-key", "Theme signature must be base64 text");
    }

    const key = decodeTrustedKey(options.trustedKeys[parsed.keyId]);
    if (!("byteLength" in key)) return key;
    const signature = decodeSignature(parsed.signature);
    if (!("byteLength" in signature)) return signature;

    let signedBytes: Uint8Array;
    try {
        const header: JsonValue = {
            contract: parsed.contract,
            version: parsed.version,
            keyId: parsed.keyId,
            algorithm: parsed.algorithm,
            payload: parsed.payload as unknown as JsonValue,
        };
        signedBytes = new Uint8Array(toBytes(`${S2DL_SIGNING_DOMAIN}${canonicalJson(header)}`));
    } catch {
        return failure("invalid-payload-shape", "Theme payload cannot be canonicalized");
    }

    if (!globalThis.crypto?.subtle) {
        return failure("crypto-unavailable", "Ed25519 Web Crypto is unavailable");
    }
    let valid = false;
    try {
        const publicKey = await globalThis.crypto.subtle.importKey(
            "raw",
            toBufferSource(key),
            S2DL_SIGNATURE_ALGORITHM,
            false,
            ["verify"],
        );
        valid = await globalThis.crypto.subtle.verify(
            S2DL_SIGNATURE_ALGORITHM,
            publicKey,
            toBufferSource(signature),
            toBufferSource(signedBytes),
        );
    } catch (error) {
        if (error instanceof DOMException && error.name === "NotSupportedError") {
            return failure("crypto-unavailable", "Ed25519 Web Crypto is unavailable");
        }
        return failure("invalid-signature", "Theme signature verification failed");
    }
    if (!valid) {
        return failure(
            "invalid-signature",
            "Theme signature does not match the approved key, domain, header, and S2DL payload",
        );
    }
    return {
        ok: true,
        status: "verified",
        payload: parsed.payload,
        keyId: parsed.keyId,
        signature: parsed.signature,
        rawText: decoded,
    };
}
