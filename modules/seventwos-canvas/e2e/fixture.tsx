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

const params = new URLSearchParams(location.search);
const tier = resolveFixtureTier(params.get("tier"));
const dark = params.get("theme") === "dark";
const tokens: Record<string, string> = dark ? {
    "--cpd-color-text-primary": "#f4f1ee",
    "--cpd-color-text-secondary": "#b9b0a9",
    "--cpd-color-text-on-solid-primary": "#fff",
    "--cpd-color-bg-canvas-default": "#171412",
    "--cpd-color-bg-subtle-primary": "#302824",
    "--cpd-color-bg-subtle-secondary": "#231e1b",
    "--cpd-color-bg-action-primary-rest": "#a87a5d",
    "--cpd-color-border-disabled": "#403832",
    "--cpd-color-border-interactive-secondary": "#76665c",
} : {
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
document.documentElement.style.colorScheme = dark ? "dark" : "light";
document.body.style.margin = "0";
document.body.style.background = dark ? "#0e0c0b" : "#e9e4df";
const adapter = new MockMemoryAdapter();
const originalUpload = adapter.uploadDocument.bind(adapter);
let uploadAttempts = 0;
adapter.uploadDocument = async (file, body) => {
    uploadAttempts += 1;
    if (params.get("upload") === "reject") throw new Error("Upload was rejected. Your files were not changed.");
    return originalUpload(file, body);
};
Object.assign(window, { memoryFixtureUploadAttempts: () => uploadAttempts });
const proofStyle = document.createElement("style");
proofStyle.textContent = ".memory-proof{width:clamp(320px,50vw,720px);margin-left:auto;min-height:100dvh}@media(max-width:390px){.memory-proof{width:100vw}}";
document.head.append(proofStyle);
createRoot(document.querySelector("#root")!).render(
    <main className="memory-proof">
        <FilesMemoryView tier={tier} adapter={adapter} localIntake={localIntake} />
    </main>,
);