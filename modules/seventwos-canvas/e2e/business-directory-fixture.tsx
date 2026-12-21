/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { createRoot } from "react-dom/client";
import { BusinessDirectory } from "../src/components/BusinessDirectory";
import "../src/style.css";

const tokens: Record<string, string> = {
    "--cpd-color-text-primary": "#181818",
    "--cpd-color-text-secondary": "#525252",
    "--cpd-color-text-on-solid-primary": "#fff",
    "--cpd-color-bg-canvas-default": "#fff",
    "--cpd-color-bg-subtle-primary": "#e8e8e8",
    "--cpd-color-bg-subtle-secondary": "#f4f4f4",
    "--cpd-color-bg-action-primary-rest": "#272727",
    "--cpd-color-border-disabled": "#d4d4d4",
    "--cpd-color-border-interactive-secondary": "#717171",
    "--cpd-space-1x": "4px",
    "--cpd-space-2x": "8px",
    "--cpd-space-3x": "12px",
    "--cpd-space-4x": "16px",
    "--cpd-space-5x": "20px",
    "--cpd-space-6x": "24px",
    "--cpd-space-12x": "48px",
    "--cpd-radius-pill-effect": "12px",
};
Object.entries(tokens).forEach(([name, value]) => document.documentElement.style.setProperty(name, value));
document.body.style.margin = "0";
const tier = new URLSearchParams(location.search).get("tier");
createRoot(document.querySelector("#root")!).render(
    <BusinessDirectory
        tier={tier === "small" ? "small" : "medium"}
        initialContext="We are evaluating one governed AI workflow for a 20-person operations team."
    />,
);
