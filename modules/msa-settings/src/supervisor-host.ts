/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

const OBFUSCATED_IPV4_RE = /^(?:0x[0-9a-f]+|[0-9]+)(?:\.(?:0x[0-9a-f]+|[0-9]+))*\.?$/i;

export function isObfuscatedIpv4(host: string): boolean {
    return OBFUSCATED_IPV4_RE.test(host);
}

export function parseCanonicalIpv4(host: string): number[] | null {
    const parts = host.split(".");
    if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return null;
    const octets = parts.map(Number);
    return octets.every((octet, index) => octet <= 255 && String(octet) === parts[index]) ? octets : null;
}

function parseIpv6Part(part: string): number[] {
    if (!part) return [];
    const segments = part.split(":");
    const last = segments.at(-1);
    if (last?.includes(".")) {
        const ipv4 = parseCanonicalIpv4(last);
        if (!ipv4) throw new TypeError("invalid IPv4 tail");
        segments.splice(-1, 1, ((ipv4[0] << 8) | ipv4[1]).toString(16), ((ipv4[2] << 8) | ipv4[3]).toString(16));
    }
    return segments.map((word) => {
        if (!/^[0-9a-f]{1,4}$/i.test(word)) throw new TypeError("invalid IPv6");
        return Number.parseInt(word, 16);
    });
}

function expandIpv6(host: string): number[] | null {
    if (!host.includes(":")) return null;
    const halves = host.split("::");
    if (halves.length > 2) return null;
    try {
        const left = parseIpv6Part(halves[0]);
        const right = parseIpv6Part(halves.length === 2 ? halves[1] : "");
        if (halves.length === 1) return left.length === 8 ? left : null;
        const missing = 8 - left.length - right.length;
        return missing >= 1 ? [...left, ...Array<number>(missing).fill(0), ...right] : null;
    } catch {
        return null;
    }
}

export function isBlockedIpv4(octets: number[]): boolean {
    if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255))
        return false;
    const [a, b] = octets;
    return (
        a === 0 ||
        a === 10 ||
        a === 127 ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && (b === 0 || b === 168)) ||
        (a === 198 && (b === 18 || b === 19)) ||
        a >= 224
    );
}

export function classifySupervisorHost(host: string): "blocked" | "public" | "invalid" {
    const normalized = host
        .toLowerCase()
        .replace(/^\[|\]$/g, "")
        .replace(/\.$/, "");
    const ipv4 = parseCanonicalIpv4(normalized);
    if (ipv4) return isBlockedIpv4(ipv4) ? "blocked" : "public";
    const ipv6 = expandIpv6(normalized);
    if (ipv6) {
        const mapped = ipv6.slice(0, 5).every((word) => word === 0) && ipv6[5] === 0xffff;
        const compatible = ipv6.slice(0, 6).every((word) => word === 0);
        const nat64 = ipv6.slice(0, 3).every((word, index) => word === [0x0064, 0xff9b, 0][index]);
        const embedded = [(ipv6[6] >> 8) & 0xff, ipv6[6] & 0xff, (ipv6[7] >> 8) & 0xff, ipv6[7] & 0xff];
        const embeddedIpv4Blocked = isBlockedIpv4(embedded);
        const blocked =
            (compatible && embeddedIpv4Blocked) ||
            (mapped && embeddedIpv4Blocked) ||
            nat64 ||
            (ipv6[0] & 0xfe00) === 0xfc00 ||
            (ipv6[0] & 0xffc0) === 0xfe80 ||
            (ipv6[0] & 0xff00) === 0xff00;
        return blocked ? "blocked" : "public";
    }
    return OBFUSCATED_IPV4_RE.test(normalized) ? "invalid" : "public";
}
