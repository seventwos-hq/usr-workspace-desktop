/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

/// <reference types="vite/client" />
declare module "*.css" {
    const sheet: CSSStyleSheet;
    export default sheet;
}
