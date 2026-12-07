/*
Copyright 2026 Seventwos

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

/* oxlint-disable react/no-array-index-key -- positional cells are immutable for validated data. */
import { type KeyboardEvent, type ReactNode, useId, useMemo, useRef, useState } from "react";
import type { Scalar, VizBlock } from "./schema";

const COLORS = [
    "var(--s2dl-dataviz-1,var(--seventwos-viz-series-1,#2457A6))",
    "var(--s2dl-dataviz-2,var(--seventwos-viz-series-2,#B45309))",
    "var(--s2dl-dataviz-3,var(--seventwos-viz-series-3,#6D28D9))",
    "var(--s2dl-dataviz-4,var(--seventwos-viz-series-4,#047857))",
    "var(--s2dl-dataviz-5,#B91C1C)",
];
const num = (v: Scalar): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined),
    text = (v: Scalar): string => (v === null ? "" : String(v));

type Focusable = HTMLElement | SVGElement;
type MarkProps = {
    "ref": (element: Focusable | null) => void;
    "role": "img";
    "tabIndex": number;
    "aria-label": string;
    "onKeyDown": (event: KeyboardEvent<Focusable>) => void;
    "className": string;
};
function useMarkNavigation(count: number): {
    active: number;
    focus: (element: Focusable | null, index: number) => void;
    move: (event: KeyboardEvent<Focusable>, index: number) => void;
} {
    const [active, setActive] = useState(0),
        marks = useRef<Array<Focusable | null>>([]);
    return {
        active: Math.min(active, Math.max(0, count - 1)),
        focus: (element, index) => {
            marks.current[index] = element;
        },
        move: (event, index) => {
            let next = index;
            if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % count;
            else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index - 1 + count) % count;
            else if (event.key === "Home") next = 0;
            else if (event.key === "End") next = count - 1;
            else return;
            event.preventDefault();
            setActive(next);
            marks.current[next]?.focus();
        },
    };
}

function Table({ block, id }: { block: VizBlock; id: string }): ReactNode {
    return (
        <div className="seventwos-viz__scroll">
            <table id={id}>
                <caption className="seventwos-viz__sr-only">
                    {block.title ? `${block.title} data` : "Visualization data"}
                </caption>
                <thead>
                    <tr>
                        {block.columns.map((c, i) => (
                            <th key={i} scope="col">
                                {c}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {block.rows.map((row, r) => (
                        <tr key={r}>
                            {row.map((cell, c) => (
                                <td key={c}>{text(cell)}</td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

function Chart({ block, id }: { block: VizBlock; id: string }): ReactNode {
    const titleId = `${id}-title`,
        chartName = `${block.title ?? block.kind} chart`,
        w = 640,
        h = 260,
        l = 44,
        t = 18,
        b = 42,
        r = 18;
    const count =
            block.kind === "pie" || block.kind === "heatmap"
                ? block.rows.reduce((total, row) => total + (block.kind === "pie" ? 1 : row.length), 0)
                : block.rows.reduce((total, row) => total + row.slice(1).filter((v) => num(v) !== undefined).length, 0),
        navigation = useMarkNavigation(count),
        markProps = (index: number, label: string): MarkProps => ({
            "ref": (element: Focusable | null) => navigation.focus(element, index),
            "role": "img" as const,
            "tabIndex": navigation.active === index ? 0 : -1,
            "aria-label": label,
            "onKeyDown": (event: KeyboardEvent<Focusable>) => navigation.move(event, index),
            "className": "seventwos-viz__mark",
        });
    const d = useMemo(() => {
        const values = block.rows.map((row) => row.slice(1).map(num)),
            domainValues =
                block.kind === "stacked"
                    ? values.map((row) => row.reduce<number>((sum, value) => sum + (value ?? 0), 0))
                    : values.flat().filter((v): v is number => v !== undefined),
            min = Math.min(0, ...domainValues),
            max = Math.max(1, ...domainValues),
            span = max - min || 1;
        return {
            values,
            min,
            max,
            x: (i: number) =>
                block.rows.length <= 1 ? (w - l - r) / 2 + l : l + (i * (w - l - r)) / (block.rows.length - 1),
            y: (v: number) => t + ((max - v) / span) * (h - t - b),
        };
    }, [block]);
    if (block.kind === "pie") {
        const vals = block.rows.map((row) => Math.max(0, num(row[1]) ?? 0)),
            total = vals.reduce((a, b) => a + b, 0);
        return (
            <svg
                id={id}
                className="seventwos-viz__svg"
                viewBox={`0 0 ${w} ${h}`}
                role="group"
                aria-labelledby={titleId}
            >
                <title id={titleId}>{chartName}</title>
                {vals.map((v, i) => {
                    const start =
                            -Math.PI / 2 + (vals.slice(0, i).reduce((a, b) => a + b, 0) / (total || 1)) * Math.PI * 2,
                        end = start + (total ? v / total : 0) * Math.PI * 2;
                    const x1 = 320 + 92 * Math.cos(start),
                        y1 = 130 + 92 * Math.sin(start),
                        x2 = 320 + 92 * Math.cos(end),
                        y2 = 130 + 92 * Math.sin(end);
                    return (
                        <g {...markProps(i, `${text(block.rows[i][0])}, ${block.columns[1] ?? "Value"}: ${v}`)} key={i}>
                            <path
                                d={`M320 130 L${x1} ${y1} A92 92 0 ${end - start > Math.PI ? 1 : 0} 1 ${x2} ${y2} Z`}
                                fill={COLORS[i % COLORS.length]}
                            />
                        </g>
                    );
                })}
                {block.rows.slice(0, 4).map((row, i) => (
                    <g key={`legend-${i}`} transform={`translate(430,${55 + i * 24})`} aria-hidden="true">
                        <rect width="12" height="12" rx="2" fill={COLORS[i % COLORS.length]} />
                        <text x="20" y="10" className="seventwos-viz__axis">
                            {Array.from(text(row[0])).slice(0, 18).join("")}
                        </text>
                    </g>
                ))}
            </svg>
        );
    }
    if (block.kind === "heatmap") {
        const nums = block.rows.flatMap((row) => row.map(num).filter((v): v is number => v !== undefined)),
            peak = Math.max(1, ...nums.map(Math.abs));
        const heatBackground = (ratio: number): string =>
            ratio < 0.34 ? "#e8edf3" : ratio < 0.67 ? "#a9c7e8" : "#2457a6";
        const heatForeground = (ratio: number): string => (ratio < 0.67 ? "#171717" : "#ffffff");
        let mark = 0;
        return (
            <div id={id} className="seventwos-viz__heatmap" role="group" aria-labelledby={titleId}>
                <span id={titleId} className="seventwos-viz__sr-only">
                    {chartName}
                </span>
                {block.rows.map((row, i) => (
                    <div className="seventwos-viz__heatrow" key={i}>
                        {row.map((cell, c) => {
                            const index = mark++;
                            return (
                                <span
                                    key={c}
                                    {...markProps(index, `${block.columns[c]}: ${text(cell)}`)}
                                    style={{
                                        background: heatBackground(Math.min(1, Math.abs(num(cell) ?? 0) / peak)),
                                        color: heatForeground(Math.min(1, Math.abs(num(cell) ?? 0) / peak)),
                                    }}
                                >
                                    {text(cell)}
                                </span>
                            );
                        })}
                    </div>
                ))}
            </div>
        );
    }
    const { values, x, y, min, max } = d,
        base = y(Math.max(0, min));
    let mark = 0;
    return (
        <svg id={id} className="seventwos-viz__svg" viewBox={`0 0 ${w} ${h}`} role="group" aria-labelledby={titleId}>
            <title id={titleId}>{chartName}</title>
            {[0, 0.25, 0.5, 0.75, 1].map((p, i) => (
                <g key={i} aria-hidden="true">
                    <line
                        x1={l}
                        x2={w - r}
                        y1={t + p * (h - t - b)}
                        y2={t + p * (h - t - b)}
                        className="seventwos-viz__grid"
                    />
                    <text x={l - 8} y={t + p * (h - t - b) + 4} textAnchor="end" className="seventwos-viz__axis">
                        {(max - p * (max - min)).toLocaleString()}
                    </text>
                </g>
            ))}
            {values.map((row, ri) =>
                row.map((n, si) => {
                    if (n === undefined) return null;
                    const index = mark++,
                        label = `${text(block.rows[ri][0])}, ${block.columns[si + 1]}: ${n}`,
                        px = x(ri),
                        py = y(n),
                        prev = ri ? y(values[ri - 1]?.[si] ?? n) : py;
                    if (block.kind === "bar" || block.kind === "stacked") {
                        const sum = row.slice(0, si).reduce<number>((a, v) => a + (v ?? 0), 0),
                            slot = (w - l - r) / Math.max(1, block.rows.length),
                            groupW = slot * 0.72,
                            barW = block.kind === "stacked" ? groupW : groupW / Math.max(1, row.length),
                            center = l + slot * (ri + 0.5),
                            bx = block.kind === "stacked" ? center - barW / 2 : center - groupW / 2 + si * barW;
                        return (
                            <g {...markProps(index, label)} key={`${ri}-${si}`}>
                                <rect
                                    x={bx}
                                    y={block.kind === "stacked" ? y(n + sum) : Math.min(py, base)}
                                    width={barW}
                                    height={Math.max(
                                        1,
                                        block.kind === "stacked" ? Math.abs(y(sum) - y(n + sum)) : Math.abs(base - py),
                                    )}
                                    fill={COLORS[si % COLORS.length]}
                                />
                            </g>
                        );
                    }
                    if (block.kind === "scatter")
                        return (
                            <g {...markProps(index, label)} key={`${ri}-${si}`}>
                                <circle cx={px} cy={py} r="5" fill={COLORS[si % COLORS.length]} />
                            </g>
                        );
                    return (
                        <g {...markProps(index, label)} key={`${ri}-${si}`}>
                            {block.kind === "area" && ri > 0 && (
                                <polygon
                                    points={`${x(ri - 1)},${base} ${x(ri - 1)},${prev} ${px},${py} ${px},${base}`}
                                    fill={COLORS[si % COLORS.length]}
                                    opacity=".22"
                                />
                            )}
                            {ri > 0 && (
                                <line
                                    x1={x(ri - 1)}
                                    y1={prev}
                                    x2={px}
                                    y2={py}
                                    stroke={COLORS[si % COLORS.length]}
                                    strokeWidth="3"
                                />
                            )}
                            <circle cx={px} cy={py} r="3" fill={COLORS[si % COLORS.length]} />
                        </g>
                    );
                }),
            )}
            {block.rows.map((row, i) => (
                <text
                    key={i}
                    x={x(i)}
                    y={h - 14}
                    textAnchor="middle"
                    className="seventwos-viz__axis"
                    aria-hidden="true"
                >
                    {Array.from(text(row[0])).slice(0, 18).join("")}
                </text>
            ))}
        </svg>
    );
}

export type VizState = "ready" | "loading" | "error";
interface VizProps {
    block?: VizBlock;
    state?: VizState;
    errorMessage?: string;
}
export function Viz({ block, state = block ? "ready" : "error", errorMessage }: VizProps): ReactNode {
    const uid = useId().replace(/:/g, ""),
        [table, setTable] = useState(block?.kind === "table");
    const label = block?.title ?? (block ? `${block.kind} visualization` : "Visualization"),
        empty = block && block.rows.length === 0;
    return (
        <section className="seventwos-viz" aria-label={label} aria-busy={state === "loading" || undefined}>
            {block && (block.title || block.description) && (
                <header>
                    {block.title && <h3>{block.title}</h3>}
                    {block.description && <p>{block.description}</p>}
                </header>
            )}
            {state === "loading" ? (
                <div className="seventwos-viz__state" role="status" aria-live="polite">
                    <span className="seventwos-viz__spinner" aria-hidden="true" />
                    Loading visualization…
                </div>
            ) : state === "error" || !block ? (
                <div className="seventwos-viz__state seventwos-viz__state--error" role="alert">
                    <strong>Visualization unavailable</strong>
                    <span>{errorMessage ?? "This visualization could not be displayed."}</span>
                </div>
            ) : empty ? (
                <div className="seventwos-viz__state" role="status">
                    No data to display.
                </div>
            ) : block.kind === "kpi" ? (
                <div className="seventwos-viz__kpis">
                    {block.rows.flatMap((row, ri) =>
                        row.map((v, ci) => (
                            <div className="seventwos-viz__kpi" key={`${ri}-${ci}`}>
                                <span>{block.columns[ci]}</span>
                                <strong>{text(v)}</strong>
                            </div>
                        )),
                    )}
                </div>
            ) : table || block.kind === "table" ? (
                <Table block={block} id={`${uid}-table`} />
            ) : (
                <Chart block={block} id={`${uid}-chart`} />
            )}
            {state === "ready" && block && !empty && block.kind !== "table" && block.kind !== "kpi" && (
                <button
                    type="button"
                    className="seventwos-viz__toggle"
                    aria-pressed={table}
                    aria-controls={table ? `${uid}-table` : `${uid}-chart`}
                    onClick={() => setTable((v) => !v)}
                >
                    {table ? "Show chart" : "Show as table"}
                </button>
            )}
        </section>
    );
}
