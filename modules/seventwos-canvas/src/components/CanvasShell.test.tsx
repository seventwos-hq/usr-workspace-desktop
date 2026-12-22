/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CanvasShell, PANEL1_VISIBLE_KEY, PANEL2_WIDTH_KEY, PANEL3_VISIBLE_KEY, PANEL_WIDTH_KEY, type CanvasShellProps } from "./CanvasShell";

const base: CanvasShellProps = {
    getAccessToken: () => "token",
    tier: "small",
    capabilities: [
        "panel3.overview",
        "panel3.plans",
        "panel3.kanban",
        "panel3.gantt",
        "panel3.files_memory",
        "panel3.modeling",
    ],
};
beforeEach(() => {
    localStorage.clear();
    document.documentElement.classList.remove("seventwos-panel-1-hidden");
    Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
});

describe("CanvasShell", () => {
    it("guards shortcuts inside editable controls and contenteditable descendants", () => {
        localStorage.setItem(PANEL3_VISIBLE_KEY, "true");
        render(
            <div>
                <input aria-label="Input target" />
                <div contentEditable suppressContentEditableWarning>
                    <span>Editable child</span>
                </div>
                <CanvasShell {...base} />
            </div>,
        );
        const cases = [screen.getByRole("textbox", { name: "Input target" }), screen.getByText("Editable child")];
        for (const target of cases) {
            fireEvent.keyDown(target, { code: "Digit1", ctrlKey: true, shiftKey: true });
            fireEvent.keyDown(target, { code: "Digit3", metaKey: true, shiftKey: true });
        }
        expect(document.documentElement).not.toHaveClass("seventwos-panel-1-hidden");
        expect(screen.queryByRole("button", { name: "Open workspace canvas" })).not.toBeInTheDocument();
        expect(localStorage.getItem(PANEL3_VISIBLE_KEY)).toBe("true");
    });
    it.each([
        ["pointerCancel", (element: HTMLElement) => fireEvent.pointerCancel(element, { pointerId: 1 })],
        ["lostPointerCapture", (element: HTMLElement) => fireEvent.lostPointerCapture(element, { pointerId: 1 })],
    ])("stops Panel 3 dragging after %s", (_name, endDrag) => {
        render(<CanvasShell {...base} />);
        const splitter = screen.getByRole("slider", { name: "Resize workspace canvas" });
        fireEvent.pointerDown(splitter, { pointerId: 1, clientX: 500 });
        fireEvent.pointerMove(splitter, { pointerId: 1, clientX: 450 });
        const widthAfterMove = splitter.getAttribute("aria-valuenow");
        endDrag(splitter);
        fireEvent.pointerMove(splitter, { pointerId: 1, clientX: 300 });
        expect(splitter).toHaveAttribute("aria-valuenow", widthAfterMove ?? "");
    });
    it("persists and keyboard-toggles Panel 1 and Panel 3 safely", () => {
        localStorage.setItem(PANEL3_VISIBLE_KEY, "false");
        localStorage.setItem(PANEL1_VISIBLE_KEY, "not-a-boolean");
        const view = render(<CanvasShell {...base} />);
        expect(screen.getByRole("button", { name: "Open workspace canvas" })).toBeInTheDocument();
        expect(document.documentElement).not.toHaveClass("seventwos-panel-1-hidden");
        fireEvent.keyDown(window, { code: "Digit1", ctrlKey: true, shiftKey: true });
        expect(document.documentElement).toHaveClass("seventwos-panel-1-hidden");
        expect(localStorage.getItem(PANEL1_VISIBLE_KEY)).toBe("false");
        fireEvent.keyDown(window, { code: "Digit3", metaKey: true, shiftKey: true });
        expect(screen.queryByRole("button", { name: "Open workspace canvas" })).not.toBeInTheDocument();
        expect(localStorage.getItem(PANEL3_VISIBLE_KEY)).toBe("true");
        view.unmount();
    });
    it.each([1280, 390])("clamps persisted Panel 2 and Panel 3 widths for a %ipx viewport", (viewport) => {
        Object.defineProperty(window, "innerWidth", { value: viewport, configurable: true });
        localStorage.setItem(PANEL_WIDTH_KEY, "9999");
        localStorage.setItem(PANEL2_WIDTH_KEY, "9999");
        render(<CanvasShell {...base} />);
        expect(screen.getByRole("slider", { name: "Resize workspace canvas" })).toHaveAttribute(
            "aria-valuenow",
            String(Math.floor(viewport / 2)),
        );
        expect(document.documentElement.style.getPropertyValue("--seventwos-panel2-width")).toBe(
            `${Math.floor(viewport / 2)}px`,
        );
    });
    it("persists active tab and reloads it", () => {
        const view = render(<CanvasShell {...base} />);
        fireEvent.click(screen.getByRole("tab", { name: "Kanban" }));
        view.unmount();
        render(<CanvasShell {...base} />);
        expect(screen.getByRole("tab", { name: "Kanban" })).toHaveAttribute("aria-selected", "true");
    });
    it("shows interest-only Modeling for non-Enterprise and a placeholder for Enterprise", () => {
        const interest = vi.fn();
        window.addEventListener("seventwos:modeling-interest", interest);
        const nonEnterprise = render(<CanvasShell {...base} />);
        fireEvent.click(screen.getByRole("tab", { name: "Modeling" }));
        expect(screen.getByRole("heading", { name: "Modeling is an Enterprise feature" })).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Request an Enterprise trial" }));
        expect(interest).toHaveBeenCalledTimes(1);
        nonEnterprise.unmount();

        render(<CanvasShell {...base} tier="enterprise" />);
        fireEvent.click(screen.getByRole("tab", { name: "Modeling" }));
        expect(screen.getByRole("heading", { name: "Modeling" })).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Request an Enterprise trial" })).not.toBeInTheDocument();
        window.removeEventListener("seventwos:modeling-interest", interest);
    });
    it("does not show Calendar on Small", () => {
        render(<CanvasShell {...base} />);
        expect(screen.queryByRole("button", { name: "Calendar" })).not.toBeInTheDocument();
    });
    it("supports Home, End, and arrow key resizing within 320px and 50vw", () => {
        render(<CanvasShell {...base} />);
        const splitter = screen.getByRole("slider", { name: "Resize workspace canvas" });
        fireEvent.keyDown(splitter, { key: "Home" });
        expect(splitter).toHaveAttribute("aria-valuenow", "320");
        fireEvent.keyDown(splitter, { key: "End" });
        expect(splitter).toHaveAttribute("aria-valuenow", "640");
        fireEvent.keyDown(splitter, { key: "ArrowLeft" });
        expect(splitter).toHaveAttribute("aria-valuenow", "624");
        expect(localStorage.getItem(PANEL_WIDTH_KEY)).toBe("624");
    });
    it("uses a roving tab stop and filters tabs with server capabilities", () => {
        render(
            <CanvasShell
                {...base}
                capabilities={["panel3.overview", "panel3.kanban"]}
                privacyLabel="Private workspace"
            />,
        );
        expect(screen.getByText("Private workspace")).toBeInTheDocument();
        expect(screen.queryByRole("tab", { name: "Plans" })).not.toBeInTheDocument();
        const overview = screen.getByRole("tab", { name: "Overview" });
        expect(overview).toHaveAttribute("tabindex", "0");
        fireEvent.keyDown(overview, { key: "ArrowRight" });
        expect(screen.getByRole("tab", { name: "Kanban" })).toHaveFocus();
        expect(screen.getByRole("tab", { name: "Kanban" })).toHaveAttribute("aria-selected", "true");
    });
    it("fails closed when the server grants no view capabilities", () => {
        render(<CanvasShell {...base} capabilities={[]} />);
        expect(screen.getByText("No workspace views are available.")).toBeInTheDocument();
        expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    });
    it("shows tabs before view capabilities are available", () => {
        const { capabilities: _capabilities, ...withoutCapabilities } = base;
        render(<CanvasShell {...withoutCapabilities} />);
        expect(screen.getByRole("tab", { name: "Plans" })).toBeInTheDocument();
        expect(screen.queryByText("No workspace views are available.")).not.toBeInTheDocument();
    });
    it("updates the width limit when the viewport changes", () => {
        render(<CanvasShell {...base} />);
        const splitter = screen.getByRole("slider", { name: "Resize workspace canvas" });
        fireEvent.keyDown(splitter, { key: "End" });
        Object.defineProperty(window, "innerWidth", { value: 480, configurable: true });
        fireEvent.resize(window);
        expect(splitter).toHaveAttribute("aria-valuemax", "240");
        expect(splitter).toHaveAttribute("aria-valuenow", "240");
    });
    it.each([
        [401, "expired", "Session expired", "Sign in again"],
        [403, "unavailable", "Workspace unavailable", "Retry"],
        [503, "unavailable", "Workspace unavailable", "Retry"],
        [400, "error", "Workspace error", "Retry"],
    ] as const)("renders %s as %s with recovery", (status, state, heading, action) => {
        render(<CanvasShell {...base} sessionState={{ state, status, message: "Details" }} />);
        expect(screen.getByRole("heading", { name: heading })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: action })).toBeInTheDocument();
    });
    it("retries through callbacks and re-authenticates expired sessions", () => {
        const retry = vi.fn();
        const reauthenticate = vi.fn();
        const view = render(
            <CanvasShell
                {...base}
                sessionState={{ state: "error", status: 400, message: "Details" }}
                onRetry={retry}
                onReauthenticate={reauthenticate}
            />,
        );
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        expect(retry).toHaveBeenCalledOnce();
        view.unmount();
        render(
            <CanvasShell
                {...base}
                sessionState={{ state: "expired", status: 401, message: "Details" }}
                onRetry={retry}
                onReauthenticate={reauthenticate}
            />,
        );
        fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));
        expect(reauthenticate).toHaveBeenCalledOnce();
    });
});
