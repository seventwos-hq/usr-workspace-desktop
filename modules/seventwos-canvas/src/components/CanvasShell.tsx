/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Api } from "@element-hq/element-web-module-api";
import { CanvasTabRegistry, type CanvasTier } from "../registry/CanvasTabRegistry";
import type { Task } from "../store/TaskSchema";
const EMPTY_TASKS: Task[] = [];
const DEFAULT_REGISTRY = new CanvasTabRegistry();
interface Props {
    tasks?: Task[];
    api?: Api;
    tier?: CanvasTier;
    registry?: CanvasTabRegistry;
    getAccessToken: () => string | undefined | Promise<string | undefined>;
}
export function CanvasShell({
    tasks = EMPTY_TASKS,
    api,
    tier = "small",
    registry = DEFAULT_REGISTRY,
    getAccessToken,
}: Props): ReactNode {
    const tabs = registry.list(tier);
    const [active, setActive] = useState(tabs[0]?.id);
    const [dismissed, setDismissed] = useState(false);
    const tab = tabs.find((item) => item.id === active) ?? tabs[0];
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
                        onClick={() => {
                            document
                                .querySelector(".seventwos-panel-3")
                                ?.classList.remove("seventwos-panel-3--dismissed");
                            setDismissed(false);
                        }}
                    >
                        Open Canvas
                    </button>,
                    document.body,
                )}
            <aside className="seventwos-canvas" aria-label="Workspace Canvas">
                <button
                    type="button"
                    className="seventwos-canvas__close"
                    aria-label="Close workspace canvas"
                    onClick={(event) => {
                        event.currentTarget
                            .closest(".seventwos-panel-3")
                            ?.classList.add("seventwos-panel-3--dismissed");
                        setDismissed(true);
                    }}
                >
                    ×
                </button>
                <nav className="seventwos-canvas__tabs" aria-label="Canvas views">
                    {tabs.map((item) => (
                        <button
                            type="button"
                            aria-current={active === item.id ? "page" : undefined}
                            key={item.id}
                            onClick={() => setActive(item.id)}
                        >
                            <span aria-hidden="true">
                                {item.icon === "overview"
                                    ? "◫"
                                    : item.icon === "board"
                                      ? "▥"
                                      : item.icon === "files"
                                        ? "▤"
                                        : "▣"}
                            </span>
                            {item.label}
                        </button>
                    ))}
                </nav>
                <main className="seventwos-canvas__view">
                    <View tasks={tasks} api={api} tier={tier} getAccessToken={getAccessToken} />
                </main>
            </aside>
        </>
    );
}
export default CanvasShell;
