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
    it("fails closed without a token when using the default vault adapter", async () => {
        const getAccessToken = vi.fn(() => undefined);
        const fetcher = vi.spyOn(globalThis, "fetch");
        render(<FilesMemoryView tier="small" getAccessToken={getAccessToken} />);

        expect(await screen.findByText("Sign in again to access Files & Memory.")).toBeInTheDocument();
        expect(getAccessToken).toHaveBeenCalledOnce();
        expect(fetcher).not.toHaveBeenCalled();
        fetcher.mockRestore();
    });
    it("reads the token through the supplied getter for each vault request", async () => {
        const getAccessToken = vi.fn(() => "canvas-token");
        const fetcher = vi
            .spyOn(globalThis, "fetch")
            .mockResolvedValue(new Response(JSON.stringify({ documents: [] }), { status: 200 }));
        render(<FilesMemoryView tier="small" getAccessToken={getAccessToken} />);

        expect(await screen.findByText("Add your first document to Files & Memory.")).toBeInTheDocument();
        expect(getAccessToken).toHaveBeenCalledOnce();
        expect(new Headers(fetcher.mock.calls[0][1]?.headers).get("Authorization")).toBe("Bearer canvas-token");
        fetcher.mockRestore();
    });
    it("shows the plan-appropriate upload and storage limits", async () => {
        render(<FilesMemoryView tier="small" adapter={new MockMemoryAdapter()} />);
        expect(await screen.findByRole("heading", { name: "Vault" })).toBeInTheDocument();
        expect(screen.getByText(/of 4 GB/)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Add document" })).toBeInTheDocument();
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
        expect(await screen.findByRole("alert")).toHaveTextContent("Files service unavailable (503).");
    });
    it("runs local Medium intake for OCR-gated image uploads", async () => {
        const adapter = new MockMemoryAdapter();
        const uploadDocument = vi.spyOn(adapter, "uploadDocument");
        const localIntake = vi.fn().mockResolvedValue({
            text: "Receipt total: $42",
            tags: ["receipt"],
            pipeline: ["PDFium", "PP-DocLayoutV3", "<=4B VLM", "gliner_small"],
        });
        render(<FilesMemoryView tier="medium" adapter={adapter} localIntake={localIntake} />);
        await screen.findByText("Launch brief v2");

        const file = new File(["image"], "receipt.png", { type: "image/png" });
        fireEvent.change(screen.getByLabelText("Upload text-native file"), { target: { files: [file] } });

        const notice = await screen.findByRole("status", { name: "Upload notice" });
        expect(notice).toHaveTextContent("receipt.png added to Files & Memory.");
        expect(localIntake).toHaveBeenCalledWith(file);
        expect(uploadDocument).toHaveBeenCalledTimes(1);
        expect(uploadDocument.mock.calls[0][1]).toMatchObject({
            text: "Receipt total: $42",
            tags: ["receipt"],
        });
        expect(uploadDocument.mock.calls[0][0]).toBe(file);
    });
    it("reports local Medium intake failures without uploading the image", async () => {
        const adapter = new MockMemoryAdapter();
        adapter.uploadDocument = vi.fn();
        const localIntake = vi.fn().mockRejectedValue(new Error("OCR could not read the image."));
        render(<FilesMemoryView tier="medium" adapter={adapter} localIntake={localIntake} />);
        await screen.findByText("Launch brief v2");

        const file = new File(["image"], "receipt.png", { type: "image/png" });
        fireEvent.change(screen.getByLabelText("Upload text-native file"), { target: { files: [file] } });

        expect(await screen.findByRole("status", { name: "Upload notice" })).toHaveTextContent(
            "OCR could not read the image.",
        );
        expect(localIntake).toHaveBeenCalledWith(file);
        expect(adapter.uploadDocument).not.toHaveBeenCalled();
    });
    it("does not run local Medium intake for text-native uploads", async () => {
        const adapter = new MockMemoryAdapter();
        const uploadDocument = vi.spyOn(adapter, "uploadDocument");
        const localIntake = vi.fn();
        render(<FilesMemoryView tier="medium" adapter={adapter} localIntake={localIntake} />);
        await screen.findByText("Launch brief v2");

        const file = new File(["%PDF-1.7\nBT approved launch plan Tj"], "brief.pdf", {
            type: "application/pdf",
        });
        fireEvent.change(screen.getByLabelText("Upload text-native file"), { target: { files: [file] } });

        expect(await screen.findByRole("status", { name: "Upload notice" })).toHaveTextContent(
            "brief.pdf added to Files & Memory.",
        );
        expect(localIntake).not.toHaveBeenCalled();
        expect(uploadDocument).toHaveBeenCalledWith(file, undefined);
    });
    it("does not run local Medium intake for non-OCR upload errors", async () => {
        const adapter = new MockMemoryAdapter();
        adapter.uploadDocument = vi.fn().mockRejectedValue(new Error("Upload service unavailable (503)."));
        const localIntake = vi.fn();
        render(<FilesMemoryView tier="medium" adapter={adapter} localIntake={localIntake} />);
        await screen.findByText("Launch brief v2");

        const file = new File(["notes"], "notes.txt", { type: "text/plain" });
        fireEvent.change(screen.getByLabelText("Upload text-native file"), { target: { files: [file] } });

        expect(await screen.findByRole("status", { name: "Upload notice" })).toHaveTextContent(
            "Upload service unavailable (503).",
        );
        expect(localIntake).not.toHaveBeenCalled();
        expect(adapter.uploadDocument).toHaveBeenCalledOnce();
        expect(adapter.uploadDocument).toHaveBeenCalledWith(file, undefined);
    });
    it("does not run local intake on Small", async () => {
        const adapter = new MockMemoryAdapter();
        const localIntake = vi.fn();
        render(<FilesMemoryView tier="small" adapter={adapter} localIntake={localIntake} />);
        await screen.findByText("Launch brief v2");

        fireEvent.change(screen.getByLabelText("Upload text-native file"), {
            target: { files: [new File(["image"], "receipt.png", { type: "image/png" })] },
        });

        expect(await screen.findByRole("status", { name: "Upload notice" })).toHaveTextContent("Paid OCR");
        expect(localIntake).not.toHaveBeenCalled();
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
    it("searches the vault by document title and tags", async () => {
        render(<FilesMemoryView tier="medium" adapter={new MockMemoryAdapter()} />);
        await screen.findByText("Launch brief v2");

        fireEvent.change(screen.getByRole("searchbox", { name: "Search Vault" }), {
            target: { value: "approved" },
        });

        expect(screen.getByText("Brand voice notes")).toBeInTheDocument();
        expect(screen.getByText("Launch brief v2")).toBeInTheDocument();
        expect(screen.queryByText("Q4 capacity forecast")).not.toBeInTheDocument();
    });
    it("shows an empty state when search has no matches", async () => {
        render(<FilesMemoryView tier="medium" adapter={new MockMemoryAdapter()} />);
        await screen.findByText("Launch brief v2");

        fireEvent.change(screen.getByRole("searchbox", { name: "Search Vault" }), {
            target: { value: "not-a-real-document" },
        });

        expect(screen.getByText("No documents match this view.")).toBeInTheDocument();
        expect(screen.queryByText("Launch brief v2")).not.toBeInTheDocument();
    });
    it("clears an active tag filter when clicked again", async () => {
        render(<FilesMemoryView tier="medium" adapter={new MockMemoryAdapter()} />);
        await screen.findByText("Launch brief v2");

        const forecastFilter = screen.getByRole("button", { name: "Filter by forecast" });
        fireEvent.click(forecastFilter);
        expect(screen.queryByText("Launch brief v2")).not.toBeInTheDocument();

        fireEvent.click(forecastFilter);
        expect(screen.getByText("Launch brief v2")).toBeInTheDocument();
        expect(forecastFilter).not.toHaveAttribute("aria-pressed", "true");
    });

    it("shows loading then an empty list state", async () => {
        let finish: (value: MemoryDocument[]) => void = () => undefined;
        const adapter = new MockMemoryAdapter();
        adapter.listDocuments = () =>
            new Promise((resolve) => {
                finish = resolve;
            });
        render(<FilesMemoryView tier="medium" adapter={adapter} />);
        expect(screen.getByRole("status")).toHaveTextContent("Loading documents");
        finish([]);
        expect(await screen.findByText("Add your first document to Files & Memory.")).toBeInTheDocument();
    });
    it("retries a failed list", async () => {
        const adapter = new MockMemoryAdapter();
        adapter.listDocuments = vi.fn().mockRejectedValueOnce(new Error("Try again")).mockResolvedValue([]);
        render(<FilesMemoryView tier="medium" adapter={adapter} />);
        const alert = await screen.findByRole("alert");
        expect(alert).toHaveTextContent("Try again");
        expect(screen.getAllByRole("alert")).toHaveLength(1);
        expect(screen.queryByText("Add your first document to Files & Memory.")).not.toBeInTheDocument();
        fireEvent.change(screen.getByLabelText("Upload text-native file"), {
            target: { files: [new File(["scan"], "scan.png", { type: "image/png" })] },
        });
        expect(await screen.findByRole("status")).toHaveTextContent("Paid OCR add-on");
        expect(screen.getByRole("alert")).toHaveTextContent("Try again");
        expect(screen.queryByRole("status", { name: "Try again" })).not.toBeInTheDocument();
        const retry = screen.getByRole("button", { name: "Retry" });
        fireEvent.click(retry);
        expect(await screen.findByText("Add your first document to Files & Memory.")).toBeInTheDocument();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
    it("ignores stale load results and disables retry while loading", async () => {
        let retryFinish: (value: MemoryDocument[]) => void = () => undefined;
        const adapter = new MockMemoryAdapter();
        adapter.listDocuments = vi
            .fn()
            .mockRejectedValueOnce(new Error("Try again"))
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        retryFinish = resolve;
                    }),
            );
        const view = render(<FilesMemoryView tier="medium" adapter={adapter} />);
        await screen.findByRole("alert");
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        expect(screen.getByRole("status")).toHaveTextContent("Loading documents");
        expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
        view.unmount();
        retryFinish([]);
        expect(screen.queryByText("Add your first document to Files & Memory.")).not.toBeInTheDocument();
    });
    it("previews and deletes a document", async () => {
        const adapter = new MockMemoryAdapter();
        adapter.previewDocument = async (id) => (await adapter.listDocuments()).find((item) => item.id === id)!;
        adapter.deleteDocument = vi.fn(async () => undefined);
        render(<FilesMemoryView tier="medium" adapter={adapter} />);
        await screen.findByText("Launch brief v2");
        fireEvent.click(screen.getAllByRole("button", { name: "Preview" })[0]);
        expect(await screen.findByLabelText("Preview Launch brief v2")).toBeInTheDocument();
        fireEvent.click(screen.getAllByRole("button", { name: "Delete" })[0]);
        fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
        expect(await screen.findByRole("status")).toHaveTextContent("Launch brief v2 deleted");
        expect(adapter.deleteDocument).toHaveBeenCalledWith("launch-v2");
    });

    it("reports preview and delete failures without removing a document", async () => {
        const adapter = new MockMemoryAdapter();
        adapter.previewDocument = vi.fn().mockRejectedValue(new Error("Preview unavailable"));
        adapter.deleteDocument = vi.fn().mockRejectedValue(new Error("Delete unavailable"));
        render(<FilesMemoryView tier="medium" adapter={adapter} />);
        await screen.findByText("Launch brief v2");

        fireEvent.click(screen.getAllByRole("button", { name: "Preview" })[0]);
        expect(await screen.findByRole("status")).toHaveTextContent("Preview unavailable");
        expect(screen.queryByLabelText("Preview Launch brief v2")).not.toBeInTheDocument();

        fireEvent.click(screen.getAllByRole("button", { name: "Delete" })[0]);
        fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
        expect(await screen.findByRole("status")).toHaveTextContent("Delete unavailable");
        expect(screen.getByText("Launch brief v2")).toBeInTheDocument();
    });
    it("uses the selected tier capacity for usage", async () => {
        const { container } = render(<FilesMemoryView tier="medium" adapter={new MockMemoryAdapter()} />);
        await screen.findByText("Launch brief v2");

        expect(screen.getByText(/ MB of 1 TB used/)).toBeInTheDocument();
        expect(container.querySelector(".seventwos-memory__usage")).toHaveAttribute(
            "aria-label",
            expect.stringMatching(/ MB of 1 TB$/),
        );
        const usageBar = container.querySelector<HTMLElement>(".seventwos-memory__usage > div");
        expect(usageBar).not.toBeNull();
        expect(Number.parseFloat(usageBar!.style.width)).toBeCloseTo((47104 / 1024 ** 4) * 100, 10);
    });

    it("rejects oversized uploads without calling the adapter", async () => {
        const adapter = new MockMemoryAdapter();
        adapter.uploadDocument = vi.fn();
        render(<FilesMemoryView tier="medium" adapter={adapter} />);
        await screen.findByText("Launch brief v2");
        const file = new File(["oversized"], "oversized.txt", { type: "text/plain" });
        Object.defineProperty(file, "size", { value: 10 * 1024 * 1024 + 1 });

        fireEvent.change(screen.getByLabelText("Upload text-native file"), { target: { files: [file] } });

        expect(await screen.findByRole("status", { name: "Upload notice" })).toHaveTextContent(
            "Files must be 10 MB or smaller.",
        );
        expect(adapter.uploadDocument).not.toHaveBeenCalled();
    });

    it("rejects oversized Medium image uploads before local intake", async () => {
        const adapter = new MockMemoryAdapter();
        adapter.uploadDocument = vi.fn();
        const localIntake = vi.fn();
        render(<FilesMemoryView tier="medium" adapter={adapter} localIntake={localIntake} />);
        await screen.findByText("Launch brief v2");
        const file = new File(["oversized image"], "receipt.png", { type: "image/png" });
        Object.defineProperty(file, "size", { value: 10 * 1024 * 1024 + 1 });

        fireEvent.change(screen.getByLabelText("Upload text-native file"), { target: { files: [file] } });

        expect(await screen.findByRole("status", { name: "Upload notice" })).toHaveTextContent(
            "Files must be 10 MB or smaller.",
        );
        expect(localIntake).not.toHaveBeenCalled();
        expect(adapter.uploadDocument).not.toHaveBeenCalled();
    });

    it("filters files by folder and shows their folder, type, and size", async () => {
        render(<FilesMemoryView tier="small" adapter={new MockMemoryAdapter()} />);
        await screen.findByText("Launch brief v2");

        expect(screen.getByRole("navigation", { name: "Document folders" })).toBeInTheDocument();
        expect(screen.getByText(/Strategy \/ Launch brief v2 · 14 KB/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Brand 1" }));
        expect(screen.queryByText("Launch brief v2")).not.toBeInTheDocument();
        expect(screen.getByText("Brand voice notes")).toBeInTheDocument();
        expect(screen.getByText("1 shown")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "All files 3" }));
        expect(screen.getByText("Launch brief v2")).toBeInTheDocument();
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
