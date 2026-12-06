/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { useMemo, useRef, useState, useEffect, type ChangeEvent, type ReactNode } from "react";
import {
    MemoryStore,
    MockMemoryAdapter,
    SMALL_LIMIT_BYTES,
    validateUpload,
    type MemoryAdapter,
    type VaultAnswer,
} from "../files/MemoryAdapter";
import type { CanvasTier } from "../registry/CanvasTabRegistry";

interface Props {
    tier?: CanvasTier;
    adapter?: MemoryAdapter;
}
const LARGE_LIMIT_BYTES = 1024 ** 4;
const formatUsage = (bytes: number, limitBytes: number): string =>
    `${(bytes / 1024 / 1024).toFixed(1)} MB of ${limitBytes === SMALL_LIMIT_BYTES ? "4 GB" : "1 TB"}`;
const defaultAdapter = new MockMemoryAdapter();

export function FilesMemoryView({ tier = "small", adapter = defaultAdapter }: Props): ReactNode {
    const store = useMemo(() => new MemoryStore(adapter), [adapter]);
    const inputRef = useRef<HTMLInputElement>(null);
    const [documents, setDocuments] = useState(store.documents);
    const [usedBytes, setUsedBytes] = useState(store.usedBytes);
    const [question, setQuestion] = useState("");
    const [search, setSearch] = useState("");
    const [tag, setTag] = useState<string | null>(null);
    const [answer, setAnswer] = useState<VaultAnswer>();
    const [notice, setNotice] = useState<string>();
    const [busy, setBusy] = useState(false);
    const limitBytes = tier === "small" ? SMALL_LIMIT_BYTES : LARGE_LIMIT_BYTES;
    useEffect(() => {
        let cancelled = false;
        void store
            .load()
            .then(() => {
                if (!cancelled) {
                    setDocuments([...store.documents]);
                    setUsedBytes(store.usedBytes);
                }
            })
            .catch((error: unknown) => {
                if (!cancelled) setNotice(error instanceof Error ? error.message : "Files & Memory failed to load.");
            });
        return () => {
            cancelled = true;
        };
    }, [store]);
    const upload = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
        if (busy) return;
        const file = event.target.files?.[0];
        if (!file) return;
        const error = validateUpload(file, store.usedBytes);
        if (error) {
            setNotice(error);
            event.target.value = "";
            return;
        }
        setBusy(true);
        try {
            await store.upload(file);
            setDocuments([...store.documents]);
            setUsedBytes(store.usedBytes);
            setNotice(`${file.name} added to Files & Memory.`);
        } catch (error) {
            setNotice(error instanceof Error ? error.message : "Upload failed.");
        } finally {
            setBusy(false);
            event.target.value = "";
        }
    };
    const ask = async (): Promise<void> => {
        if (busy || !question.trim()) return;
        setBusy(true);
        try {
            setAnswer(await store.ask(question));
        } catch (error) {
            setNotice(error instanceof Error ? error.message : "Ask failed.");
        } finally {
            setBusy(false);
        }
    };
    const mark = async (id: string, outdated: boolean): Promise<void> => {
        if (busy) return;
        setBusy(true);
        try {
            await store.markOutdated(id, outdated);
            setDocuments([...store.documents]);
            setUsedBytes(store.usedBytes);
            setNotice(outdated ? "Marked as outdated. It will not ground future answers." : "Restored to current memory.");
        } catch (error) {
            setNotice(error instanceof Error ? error.message : "Document update failed.");
        } finally {
            setBusy(false);
        }
    };
    const visibleDocuments = documents.filter((item) => {
        const haystack = `${item.title} ${item.summary} ${item.collection} ${item.tags.join(" ")}`.toLowerCase();
        return haystack.includes(search.trim().toLowerCase()) && (!tag || item.tags.includes(tag));
    });
    const tags = Array.from(new Set(documents.flatMap((item) => item.tags))).sort();
    return (
        <section className="seventwos-memory" aria-labelledby="memory-title">
            <header className="seventwos-memory__header">
                <div>
                    <span className="seventwos-memory__eyebrow">{tier.toUpperCase()} · FILES & MEMORY</span>
                    <h2 id="memory-title">Vault</h2>
                    <p>Everything your workspace needs to remember.</p>
                </div>
                <button
                    type="button"
                    className="btn btn--primary"
                    onClick={() => inputRef.current?.click()}
                    disabled={busy}
                >
                    <span className="btn__label">Add document</span>
                </button>
                <input
                    ref={inputRef}
                    className="seventwos-memory__input"
                    type="file"
                    aria-label="Upload text-native file"
                    accept=".txt,.md,.markdown,.csv,.json,.pdf"
                    onChange={upload}
                />
            </header>
            <div className="seventwos-memory__toolbar">
                <label className="seventwos-memory__search">
                    <span aria-hidden="true">⌕</span>
                    <input type="search" aria-label="Search Vault" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search documents and tags" />
                </label>
                <span>{documents.length} documents</span>
            </div>
            <div className="seventwos-memory__tags" aria-label="Filter by tag">
                <button type="button" className={!tag ? "is-active" : ""} onClick={() => setTag(null)}>All documents</button>
                {tags.map((value) => <button type="button" key={value} className={tag === value ? "is-active" : ""} aria-label={`Filter by ${value}`} onClick={() => setTag(tag === value ? null : value)}>#{value}</button>)}
            </div>
            <div className="seventwos-memory__usage" aria-label={formatUsage(usedBytes, limitBytes)}>
                <div style={{ width: `${Math.min((usedBytes / limitBytes) * 100, 100)}%` }} />
            </div>
            <p className="seventwos-memory__usage-label">
                {formatUsage(usedBytes, limitBytes)} used · Text-native files are searchable
            </p>
            {notice && (
                <p className="seventwos-memory__notice" role="status">
                    {notice}
                </p>
            )}
            <div className="seventwos-memory__grid">
                <div>
                    <div className="seventwos-memory__section-heading"><h3>Documents</h3><span>{visibleDocuments.length} shown</span></div>
                    <ul className="seventwos-memory__documents">
                        {visibleDocuments.map((item) => (
                            <li key={item.id} className={item.outdated ? "is-outdated" : ""}>
                                <div>
                                    <span className="seventwos-memory__kind">{item.kind}</span>
                                    <strong>{item.title}</strong>
                                    <div className="seventwos-memory__document-tags">{item.tags.map((value) => <span key={value}>#{value}</span>)}</div>
                                    <p>{item.summary}</p>
                                    <small>
                                        {item.owner} · Updated {item.updatedAt}
                                    </small>
                                    {item.outdated && <span className="seventwos-memory__badge">Outdated</span>}
                                </div>
                                <button
                                    type="button"
                                    className="btn btn--ghost"
                                    onClick={() => void mark(item.id, !item.outdated)}
                                    disabled={busy}
                                >
                                    <span className="btn__label">{item.outdated ? "Restore" : "Mark outdated"}</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                    {visibleDocuments.length === 0 && <p className="seventwos-memory__empty">No documents match this view.</p>}
                </div>
                <aside className="seventwos-memory__qa" aria-label="Ask your files">
                    <span className="seventwos-memory__eyebrow">GROUNDED ANSWERS</span>
                    <h3>Ask Vault</h3>
                    <p>Answers use only your current documents and cite every source.</p>
                    <label htmlFor="memory-question">Your question</label>
                    <textarea
                        id="memory-question"
                        value={question}
                        onChange={(e) => setQuestion(e.target.value)}
                        placeholder="What is the current launch plan?"
                    />
                    <button
                        type="button"
                        className="btn btn--primary"
                        disabled={busy || !question.trim()}
                        onClick={() => void ask()}
                    >
                        <span className="btn__label">Ask files</span>
                    </button>
                    {answer && (
                        <article className="seventwos-memory__answer">
                            <p>{answer.answer}</p>
                            {answer.citations.map((citation) => (
                                <blockquote key={citation.id}>
                                    <strong>{citation.title}</strong>
                                    <span>{citation.excerpt}</span>
                                </blockquote>
                            ))}
                            {answer.citations.length === 0 && <small>No current sources were cited.</small>}
                        </article>
                    )}
                </aside>
            </div>
        </section>
    );
}
export default FilesMemoryView;
