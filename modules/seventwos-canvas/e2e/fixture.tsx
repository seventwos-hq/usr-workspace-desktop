/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import React from "react";
import { createRoot } from "react-dom/client";
import { FilesMemoryView } from "../src/components/FilesMemoryView";
import { MockMemoryAdapter } from "../src/files/MemoryAdapter";
import { localIntake, resolveFixtureTier } from "../src/fixture";
import "../src/style.css";

const tier = resolveFixtureTier(new URLSearchParams(location.search).get("tier"));
const tokens: Record<string, string> = {
    "--cpd-color-text-primary": "#2d2926",
    "--cpd-color-text-secondary": "#746b64",
    "--cpd-color-text-on-solid-primary": "#fff",
    "--cpd-color-bg-canvas-default": "#fffdfb",
    "--cpd-color-bg-subtle-primary": "#f0e7df",
    "--cpd-color-bg-subtle-secondary": "#f8f3ee",
    "--cpd-color-bg-action-primary-rest": "#6f4b38",
    "--cpd-color-border-disabled": "#e2d9d1",
    "--cpd-color-border-interactive-secondary": "#bca99c",
    "--cpd-space-1x": "4px",
    "--cpd-space-2x": "8px",
    "--cpd-space-3x": "12px",
    "--cpd-space-4x": "16px",
    "--cpd-space-5x": "20px",
    "--cpd-space-6x": "24px",
    "--cpd-space-8x": "32px",
};
Object.entries(tokens).forEach(([k, v]) => document.documentElement.style.setProperty(k, v));
createRoot(document.querySelector("#root")!).render(
    <FilesMemoryView tier={tier} adapter={new MockMemoryAdapter()} localIntake={localIntake} />,
);