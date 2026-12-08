/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import type { MediumIntakeResult } from "./files/MemoryAdapter";
import type { CanvasTier } from "./registry/CanvasTabRegistry";

export function resolveFixtureTier(value: string | null): CanvasTier {
    return value === "small" || value === "medium" ? value : "small";
}

export async function localIntake(file: File): Promise<MediumIntakeResult> {
    return {
        text: await file.text(),
        tags: ["medium", "local-intake"],
        pipeline: ["local-text", "local-tags"],
    };
}
