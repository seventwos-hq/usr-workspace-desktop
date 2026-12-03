/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FilesMemoryView } from "./FilesMemoryView";
import { MockMemoryAdapter } from "../files/MemoryAdapter";

describe("FilesMemoryView", () => {
    it("offers the Paid OCR gate for Small image documents", async () => {
        render(<FilesMemoryView tier="small" adapter={new MockMemoryAdapter()} />);
        expect(await screen.findByText("Files & Memory")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: /receipt scan/i }));
        expect(screen.getByText("Paid OCR")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: /unlock paid ocr/i })).toBeInTheDocument();
    });

    it("shows Medium collections, tags, superseded versions and a Q&A drawer", async () => {
        render(<FilesMemoryView tier="medium" adapter={new MockMemoryAdapter()} />);
        expect(await screen.findByRole("heading", { name: "Vault" })).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: /launch brief v1/i }));
        expect(screen.getAllByText("Superseded").length).toBeGreaterThan(0);
        fireEvent.click(screen.getByRole("button", { name: /ask vault/i }));
        fireEvent.change(screen.getByLabelText("Ask a question"), { target: { value: "What changed in launch?" } });
        fireEvent.click(screen.getByRole("button", { name: /^ask$/i }));
        expect(await screen.findByText(/launch plan consolidates/i)).toBeInTheDocument();
    });
});
