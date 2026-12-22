/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Api } from "@element-hq/element-web-module-api";
import { CanvasTabRegistry, type CanvasTier } from "../registry/CanvasTabRegistry";
import type { Panel3FailureState } from "../session/Panel3SessionClient";
import type { Task } from "../store/TaskSchema";
import type { Plan, PlansMutation } from "../store/PlansSequencerAdapter";

const EMPTY_TASKS: Task[] = [];
const DEFAULT_REGISTRY = new CanvasTabRegistry();
export const PANEL_WIDTH_KEY = "seventwos.canvas.panelWidth";
const ACTIVE_TAB_KEY = "seventwos.canvas.activeTab";
export const PANEL1_VISIBLE_KEY = "seventwos.canvas.panel1.visible";
export const PANEL2_WIDTH_KEY = "seventwos.canvas.panel2.width";
export const PANEL3_VISIBLE_KEY = "seventwos.canvas.panel3.visible";
const MIN_WIDTH = 320;
const RESIZE_STEP = 16;
const ICON_GLYPHS: Record<string, string> = {
    overview: "◫",
    board: "▥",
    files: "▤",
    timeline: "▣",
    modeling: "◇",
};
function iconGlyph(icon: string): string {
    return ICON_GLYPHS[icon] ?? "▣";
}
export interface CanvasSessionState {
    state: Panel3FailureState;
    status?: number;
    message: string;
}
export interface CanvasShellProps {
    tasks?: Task[];
    plans?: Plan[];
    onMutate?: (mutation: PlansMutation) => Promise<void>;
    api?: Api;
    tier?: CanvasTier;
    registry?: CanvasTabRegistry;
    capabilities?: string[];
    privacyLabel?: string;
    getAccessToken: () => string | undefined | Promise<string | undefined>;
    sessionState?: CanvasSessionState;
    onRetry?: () => void;
    onReauthenticate?: () => void;
}
function maxWidth(): number {
    return Math.max(1, Math.floor(window.innerWidth / 2));
}
function minWidth(): number {
    return Math.min(MIN_WIDTH, maxWidth());
}
function readNumber(key = PANEL_WIDTH_KEY): number {
    const stored = Number(localStorage.getItem(key));
    return Number.isFinite(stored) && stored >= minWidth() ? stored : 360;
}
function readVisible(key: string): boolean {
    return localStorage.getItem(key) !== "false";
}
function Failure({
    sessionState,
    onRetry,
    onReauthenticate,
}: Pick<CanvasShellProps, "sessionState" | "onRetry" | "onReauthenticate">): ReactNode {
    if (!sessionState) return null;
    const expired = sessionState.state === "expired";
    const heading = expired
        ? "Session expired"
        : sessionState.state === "unavailable"
          ? "Workspace unavailable"
          : "Workspace error";
    return (
        <section className={`seventwos-canvas__state seventwos-canvas__state--${sessionState.state}`} role="alert">
            <h1>{heading}</h1>
            <p>{sessionState.message}</p>
            <button type="button" onClick={expired ? onReauthenticate : onRetry}>
                {expired ? "Sign in again" : "Retry"}
            </button>
        </section>
    );
}
export function CanvasShell({
    tasks = EMPTY_TASKS,
    plans,
    onMutate,
    api,
    tier = "small",
    registry = DEFAULT_REGISTRY,
    capabilities,
    privacyLabel,
    getAccessToken,
    sessionState,
    onRetry,
    onReauthenticate,
}: CanvasShellProps): ReactNode {
    const tabs = useMemo(() => registry.list(tier, capabilities), [registry, tier, capabilities]);
    const initialTab = tabs[0]?.id;
    const [active, setActive] = useState(() => {
        const persisted = localStorage.getItem(ACTIVE_TAB_KEY);
        return tabs.some((item) => item.id === persisted) ? persisted : initialTab;
    });
    const [dismissed, setDismissed] = useState(() => !readVisible(PANEL3_VISIBLE_KEY));
    const [panel1Visible, setPanel1Visible] = useState(() => readVisible(PANEL1_VISIBLE_KEY));
    const [viewportMax, setViewportMax] = useState(maxWidth);
    const [width, setWidth] = useState(() => Math.min(readNumber(), viewportMax));
    const tabRefs = useRef(new Map<string, HTMLButtonElement>());
    const tab = tabs.find((item) => item.id === active) ?? tabs[0];
    useEffect(() => {
        if (tab) localStorage.setItem(ACTIVE_TAB_KEY, tab.id);
    }, [tab]);
    useEffect(() => {
        localStorage.setItem(PANEL_WIDTH_KEY, String(width));
    }, [width]);
    useEffect(() => {
        document.documentElement.style.setProperty("--seventwos-panel3-width", `${width}px`);
    }, [width]);
    useEffect(() => {
        const panel2 = document.querySelector<HTMLElement>(".mx_MainSplit, #matrixchat");
        const persisted = Math.min(readNumber(PANEL2_WIDTH_KEY), viewportMax);
        document.documentElement.style.setProperty("--seventwos-panel2-width", `${persisted}px`);
        if (!panel2) return;
        const observer = new ResizeObserver(([entry]) => {
            const next = Math.round(entry.contentRect.width);
            localStorage.setItem(PANEL2_WIDTH_KEY, String(next));
            document.documentElement.style.setProperty("--seventwos-panel2-width", `${next}px`);
        });
        observer.observe(panel2);
        return () => observer.disconnect();
    }, [viewportMax]);
    useEffect(
        () => () => {
            document.documentElement.classList.remove("seventwos-panel-1-hidden");
            document.documentElement.style.removeProperty("--seventwos-panel2-width");
            document.documentElement.style.removeProperty("--seventwos-panel3-width");
        },
        [],
    );
    useEffect(() => {
        localStorage.setItem(PANEL3_VISIBLE_KEY, String(!dismissed));
        document.querySelector(".seventwos-panel-3")?.classList.toggle("seventwos-panel-3--dismissed", dismissed);
    }, [dismissed]);
    useEffect(() => {
        localStorage.setItem(PANEL1_VISIBLE_KEY, String(panel1Visible));
        document.documentElement.classList.toggle("seventwos-panel-1-hidden", !panel1Visible);
    }, [panel1Visible]);
    useEffect(() => {
        const togglePanel = (event: globalThis.KeyboardEvent): void => {
            const target = event.target;
            if (target instanceof HTMLElement && target.matches("input, textarea, select, [contenteditable='true']")) return;
            if (!(event.ctrlKey || event.metaKey) || !event.shiftKey) return;
            if (event.code === "Digit1") {
                event.preventDefault();
                setPanel1Visible((visible) => !visible);
            } else if (event.code === "Digit3") {
                event.preventDefault();
                setDismissed((hidden) => !hidden);
            }
        };
        window.addEventListener("keydown", togglePanel);
        return () => window.removeEventListener("keydown", togglePanel);
    }, []);
    useEffect(() => {
        const handleResize = (): void => {
            const nextMax = maxWidth();
            setViewportMax(nextMax);
            setWidth((current) => Math.min(nextMax, Math.max(minWidth(), current)));
        };
        window.addEventListener("resize", handleResize);
        return () => window.removeEventListener("resize", handleResize);
    }, []);
    const resize = (next: number): void => setWidth(Math.min(viewportMax, Math.max(minWidth(), next)));
    const dragStart = useRef<{ x: number; width: number } | null>(null);
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
        if (event.key === "Home") resize(minWidth());
        else if (event.key === "End") resize(viewportMax);
        else if (event.key === "ArrowLeft") resize(width - RESIZE_STEP);
        else if (event.key === "ArrowRight") resize(width + RESIZE_STEP);
        else return;
        event.preventDefault();
    };
    const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
        let next = index;
        if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
        else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = tabs.length - 1;
        else return;
        event.preventDefault();
        const nextTab = tabs[next];
        setActive(nextTab.id);
        tabRefs.current.get(nextTab.id)?.focus();
    };
    if (!tab) return <div className="seventwos-canvas__empty">No workspace views are available.</div>;
    const View = tab.component;
    return (
        <>
            {dismissed &&
                createPortal(
                    <button
                        type="button"
                        className="seventwos-canvas__reopen seventwos-canvas__reopen--visible"
                        aria-label="Open workspace canvas"
                        title="Open workspace canvas (Ctrl/⌘+Shift+3)"
                        onClick={() => setDismissed(false)}
                    >
                        Open Canvas
                    </button>,
                    document.body,
                )}
            <aside className="seventwos-canvas" aria-label="Workspace Canvas">
                <div
                    className="seventwos-canvas__splitter"
                    role="slider"
                    aria-orientation="horizontal"
                    aria-label="Resize workspace canvas"
                    aria-valuemin={minWidth()}
                    aria-valuemax={viewportMax}
                    aria-valuenow={width}
                    aria-valuetext={`${width} pixels`}
                    tabIndex={0}
                    onKeyDown={onKeyDown}
                    onPointerDown={(event) => {
                        dragStart.current = { x: event.clientX, width };
                        event.currentTarget.setPointerCapture(event.pointerId);
                    }}
                    onPointerMove={(event) => {
                        if (!dragStart.current) return;
                        resize(dragStart.current.width + dragStart.current.x - event.clientX);
                    }}
                    onPointerUp={(event) => {
                        dragStart.current = null;
                        event.currentTarget.releasePointerCapture(event.pointerId);
                    }}
                >
                </div>
                <button
                    type="button"
                    className="seventwos-canvas__close"
                    aria-label="Close workspace canvas"
                    title="Close workspace canvas (Ctrl/⌘+Shift+3)"
                    onClick={() => setDismissed(true)}
                >
                    ×
                </button>
                {privacyLabel && <p className="seventwos-canvas__privacy">{privacyLabel}</p>}
                <nav className="seventwos-canvas__tabs" aria-label="Canvas views" role="tablist">
                    {tabs.map((item, index) => (
                        <button
                            type="button"
                            role="tab"
                            aria-selected={tab.id === item.id}
                            aria-controls="seventwos-canvas-view"
                            tabIndex={tab.id === item.id ? 0 : -1}
                            id={`seventwos-canvas-tab-${item.id}`}
                            ref={(node) => {
                                if (node) tabRefs.current.set(item.id, node);
                                else tabRefs.current.delete(item.id);
                            }}
                            key={item.id}
                            onClick={() => setActive(item.id)}
                            onKeyDown={(event) => onTabKeyDown(event, index)}
                        >
                            <span aria-hidden="true">{iconGlyph(item.icon)}</span>
                            {item.label}
                        </button>
                    ))}
                </nav>
                <main
                    className="seventwos-canvas__view"
                    id="seventwos-canvas-view"
                    role="tabpanel"
                    aria-labelledby={`seventwos-canvas-tab-${tab.id}`}
                >
                    {sessionState ? (
                        <Failure sessionState={sessionState} onRetry={onRetry} onReauthenticate={onReauthenticate} />
                    ) : (
                        <View
                            tasks={tasks}
                            plans={plans}
                            onMutate={onMutate}
                            api={api}
                            tier={tier}
                            getAccessToken={getAccessToken}
                        />
                    )}
                </main>
            </aside>
        </>
    );
}
export default CanvasShell;
