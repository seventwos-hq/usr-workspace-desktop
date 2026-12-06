/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FilesMemoryView } from "./FilesMemoryView";
import { MockMemoryAdapter, type MemoryDocument } from "../files/MemoryAdapter";

describe("FilesMemoryView", () => {
    it("shows the Small upload and 4 GB limits", async () => {
        render(<FilesMemoryView tier="small" adapter={new MockMemoryAdapter()} />);
        expect(await screen.findByRole("heading", { name: "Files & Memory" })).toBeInTheDocument();
        expect(screen.getByText(/of 4 GB/)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Upload file" })).toBeInTheDocument();
    });
    it("answers with visible source citations", async () => {
        render(<FilesMemoryView tier="small" adapter={new MockMemoryAdapter()} />);
        await screen.findByText("Launch brief v2");
        fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "What changed in launch?" } });
        fireEvent.click(screen.getByRole("button", { name: "Ask files" }));
        expect((await screen.findAllByText(/launch plan consolidates/i)).length).toBeGreaterThan(0);
        expect(screen.getAllByText("Launch brief v2")).toHaveLength(2);
    });
    it("shows load adapter failures", async () => {
        const adapter = new MockMemoryAdapter();
        adapter.listDocuments = async () => {
            throw new Error("Files service unavailable (503).");
        };
        render(<FilesMemoryView tier="small" adapter={adapter} />);
        expect(await screen.findByRole("status")).toHaveTextContent("Files service unavailable (503).");
    });
    it("shows upload adapter failures", async () => {
        const adapter = new MockMemoryAdapter();
        adapter.uploadDocument = async () => {
            throw new Error("Upload service unavailable (503).");
        };
        render(<FilesMemoryView tier="small" adapter={adapter} />);
        await screen.findByText("Launch brief v2");
        fireEvent.change(screen.getByLabelText("Upload text-native file"), {
            target: { files: [new File(["notes"], "notes.txt", { type: "text/plain" })] },
        });
        expect(await screen.findByRole("status")).toHaveTextContent("Upload service unavailable (503).");
    });
    it("blocks uploads and row actions while an operation is busy", async () => {
        const adapter = new MockMemoryAdapter();
        let finishMark: () => void = () => undefined;
        const markOutdated = adapter.markOutdated.bind(adapter);
        adapter.markOutdated = vi.fn(
            (id, outdated) =>
                new Promise<MemoryDocument>((resolve, reject) => {
                    finishMark = () => markOutdated(id, outdated).then(resolve, reject);
                }),
        );
        adapter.uploadDocument = vi.fn(adapter.uploadDocument);
        render(<FilesMemoryView tier="small" adapter={adapter} />);
        await screen.findByText("Launch brief v2");

        fireEvent.click(screen.getAllByRole("button", { name: "Mark outdated" })[0]);
        expect(screen.getAllByRole("button", { name: "Mark outdated" })[0]).toBeDisabled();
        fireEvent.change(screen.getByLabelText("Upload text-native file"), {
            target: { files: [new File(["notes"], "notes.txt", { type: "text/plain" })] },
        });
        expect(adapter.uploadDocument).not.toHaveBeenCalled();

        finishMark();
        expect(await screen.findByRole("status")).toHaveTextContent("Marked as outdated");
    });
    it("shows ask adapter failures", async () => {
        const adapter = new MockMemoryAdapter();
        adapter.askDocuments = async () => {
            throw new Error("Answer service unavailable (503).");
        };
        render(<FilesMemoryView tier="small" adapter={adapter} />);
        await screen.findByText("Launch brief v2");
        fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "What changed in launch?" } });
        fireEvent.click(screen.getByRole("button", { name: "Ask files" }));
        expect(await screen.findByRole("status")).toHaveTextContent("Answer service unavailable (503).");
        expect(screen.getByRole("button", { name: "Ask files" })).toBeEnabled();
    });
    it("shows mark adapter failures", async () => {
        const adapter = new MockMemoryAdapter();
        adapter.markOutdated = async () => {
            throw new Error("Document update unavailable (503).");
        };
        render(<FilesMemoryView tier="small" adapter={adapter} />);
        await screen.findByText("Launch brief v2");
        fireEvent.click(screen.getAllByRole("button", { name: "Mark outdated" })[0]);
        expect(await screen.findByRole("status")).toHaveTextContent("Document update unavailable (503).");
        expect(screen.getAllByRole("button", { name: "Mark outdated" })[0]).toBeEnabled();
    });
    it("marks facts outdated and reports the OCR gate", async () => {
        render(<FilesMemoryView tier="small" adapter={new MockMemoryAdapter()} />);
        await screen.findByText("Launch brief v2");
        fireEvent.click(screen.getAllByRole("button", { name: "Mark outdated" })[0]);
        expect(await screen.findByText(/will not ground future answers/i)).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText("Upload text-native file"), {
            target: { files: [new File(["scan"], "scan.png", { type: "image/png" })] },
        });
        expect(await screen.findByRole("status")).toHaveTextContent(/Paid OCR add-on/);
    });
});
