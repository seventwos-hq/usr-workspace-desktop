/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BusinessDirectory, businessDirectoryFixture, isDirectoryTierEnabled } from "./BusinessDirectory";

describe("BusinessDirectory", () => {
    it("uses a clean Small off-state", () => {
        expect(isDirectoryTierEnabled("small")).toBe(false);
        render(<BusinessDirectory tier="small" />);
        expect(screen.getByRole("heading", { name: "Directory is off for Small" })).toBeVisible();
        expect(screen.queryByLabelText("Draft context")).not.toBeInTheDocument();
    });

    it("renders every typed detail section from mock fixtures", () => {
        render(<BusinessDirectory tier="medium" services={businessDirectoryFixture} />);
        for (const label of ["Overview", "Service", "Organisation", "Expertise", "Deliverables", "Process"]) {
            fireEvent.click(screen.getByRole("button", { name: label }));
            expect(screen.getByRole("button", { name: label })).toHaveAttribute("aria-pressed", "true");
        }
    });

    it("keeps room requests isolated and local", () => {
        render(<BusinessDirectory tier="large" />);
        fireEvent.click(screen.getByRole("button", { name: "Request an isolated room" }));
        expect(screen.getByRole("status")).toHaveTextContent("No request was sent");
    });

    it("saves and discards a private editable context draft", () => {
        render(<BusinessDirectory tier="enterprise" initialContext="Saved locally" />);
        const draft = screen.getByLabelText("Draft context");
        fireEvent.change(draft, { target: { value: "Private outcome" } });
        fireEvent.click(screen.getByRole("button", { name: "Save private draft" }));
        expect(screen.getByRole("button", { name: "Saved privately" })).toBeDisabled();
        fireEvent.change(draft, { target: { value: "Unsaved" } });
        fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
        expect(draft).toHaveValue("Private outcome");
    });
});
