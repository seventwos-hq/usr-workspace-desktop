/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { useCallback, useMemo, useRef, useState, useEffect, type ChangeEvent, type ReactNode } from "react";
import {
    MemoryStore,
    SMALL_LIMIT_BYTES,
    OCR_REQUIRED_ERROR,
    type MemoryDocument,
    type MediumIntakeResult,
    validateUpload,
    type MemoryAdapter,
    type VaultAnswer,
} from "../files/MemoryAdapter";
import type { CanvasTier } from "../registry/CanvasTabRegistry";
import { VaultApiClient } from "../files/VaultApiClient";

interface Props {
    tier?: CanvasTier;
    adapter?: MemoryAdapter;
    localIntake?: (file: File) => Promise<MediumIntakeResult>;
    getAccessToken?: () => string | undefined | Promise<string | undefined>;
}
const LARGE_LIMIT_BYTES = 1024 ** 4;
const formatUsage = (bytes: number, limitBytes: number): string =>
    `${(bytes / 1024 / 1024).toFixed(1)} MB of ${limitBytes === SMALL_LIMIT_BYTES ? "4 GB" : "1 TB"}`;
const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`;
    return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
};

export function FilesMemoryView({ tier = "small", adapter, localIntake, getAccessToken }: Props): ReactNode {
    const resolvedAdapter = useMemo(
        () => adapter ?? new VaultApiClient({ accessToken: getAccessToken }),
        [adapter, getAccessToken],
    );
    const store = useMemo(() => new MemoryStore(resolvedAdapter), [resolvedAdapter]);
    const inputRef = useRef<HTMLInputElement>(null);
    const mountedRef = useRef(true);
    const loadRequestRef = useRef(0);
    const [documents, setDocuments] = useState(store.documents);
    const [usedBytes, setUsedBytes] = useState(store.usedBytes);
    const [question, setQuestion] = useState("");
    const [search, setSearch] = useState("");
    const [tag, setTag] = useState<string | null>(null);
    const [folder, setFolder] = useState<string | null>(null);
    const [answer, setAnswer] = useState<VaultAnswer>();
    const [notice, setNotice] = useState<string>();
    const [loadError, setLoadError] = useState<string>();
    const [busy, setBusy] = useState(false);
    const [loading, setLoading] = useState(true);
    const [preview, setPreview] = useState<MemoryDocument>();
    const [deletePending, setDeletePending] = useState<string>();
    const limitBytes = tier === "small" ? SMALL_LIMIT_BYTES : LARGE_LIMIT_BYTES;
    const load = useCallback(async (): Promise<void> => {
        const requestId = ++loadRequestRef.current;
        setLoading(true);
        setLoadError(undefined);
        setNotice(undefined);
        try {
            await store.load();
            if (!mountedRef.current || requestId !== loadRequestRef.current) return;
            setDocuments([...store.documents]);
            setUsedBytes(store.usedBytes);
        } catch (error) {
            if (!mountedRef.current || requestId !== loadRequestRef.current) return;
            setLoadError(error instanceof Error ? error.message : "Files & Memory failed to load.");
        } finally {
            if (mountedRef.current && requestId === loadRequestRef.current) setLoading(false);
        }
    }, [store]);
    useEffect(() => {
        mountedRef.current = true;
        void load();
        return () => {
            mountedRef.current = false;
            loadRequestRef.current += 1;
        };
    }, [load]);
    const upload = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
        if (busy) return;
        const file = event.target.files?.[0];
        if (!file) return;
        const error = validateUpload(file, store.usedBytes, limitBytes);
        const mediumIntake = tier === "medium" ? localIntake : undefined;
        const ocrRequired = error === OCR_REQUIRED_ERROR;
        if (error && !(ocrRequired && mediumIntake)) {
            setNotice(error);
            event.target.value = "";
            return;
        }
        setBusy(true);
        try {
            const intake = ocrRequired && mediumIntake ? await mediumIntake(file) : undefined;
            await store.upload(file, intake);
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
    const openPreview = async (id: string): Promise<void> => {
        if (busy) return;
        setBusy(true);
        try {
            setPreview(await store.preview(id));
        } catch (error) {
            setNotice(error instanceof Error ? error.message : "Preview failed.");
        } finally {
            setBusy(false);
        }
    };
    const remove = async (document: MemoryDocument): Promise<void> => {
        if (busy || deletePending !== document.id) {
            setDeletePending(document.id);
            return;
        }
        setBusy(true);
        try {
            await store.delete(document.id);
            setDocuments([...store.documents]);
            setUsedBytes(store.usedBytes);
            setPreview(undefined);
            setDeletePending(undefined);
            setNotice(`${document.title} deleted.`);
        } catch (error) {
            setNotice(error instanceof Error ? error.message : "Delete failed.");
        } finally {
            setBusy(false);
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
            setNotice(
                outdated ? "Marked as outdated. It will not ground future answers." : "Restored to current memory.",
            );
        } catch (error) {
            setNotice(error instanceof Error ? error.message : "Document update failed.");
        } finally {
            setBusy(false);
        }
    };
    const visibleDocuments = documents.filter((item) => {
        const haystack = `${item.title} ${item.summary} ${item.collection} ${item.tags.join(" ")}`.toLowerCase();
        return haystack.includes(search.trim().toLowerCase()) &&
            (!tag || item.tags.includes(tag)) &&
            (!folder || item.collection === folder);
    });
    const tags = Array.from(new Set(documents.flatMap((item) => item.tags))).sort();
    const folders = Array.from(new Set(documents.map((item) => item.collection))).sort();
    return (
        <section className="seventwos-memory" aria-labelledby="memory-title">
            {loading && (
                <p className="seventwos-memory__notice" role="status">
                    Loading documents…
                </p>
            )}
            {loadError && (
                <div className="seventwos-memory__error">
                    <p role="alert">{loadError}</p>
                    <button className="btn btn--ghost" type="button" disabled={loading} onClick={() => void load()}>
                        <span className="btn__label">Retry</span>
                    </button>
                </div>
            )}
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
                    aria-describedby="upload-requirements"
                    accept={
                        tier === "medium" && localIntake
                            ? ".txt,.md,.markdown,.csv,.json,.pdf,image/*"
                            : ".txt,.md,.markdown,.csv,.json,.pdf"
                    }
                    onChange={upload}
                />
            </header>
            <div className="seventwos-memory__toolbar">
                <label className="seventwos-memory__search">
                    <span aria-hidden="true">⌕</span>
                    <input
                        type="search"
                        aria-label="Search Vault"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder="Search documents and tags"
                    />
                </label>
                <span>{documents.length} documents</span>
            </div>
            <div className="seventwos-memory__tags" aria-label="Filter by tag">
                <button type="button" className={!tag ? "is-active" : ""} onClick={() => setTag(null)}>
                    All documents
                </button>
                {tags.map((value) => (
                    <button
                        type="button"
                        key={value}
                        className={tag === value ? "is-active" : ""}
                        aria-label={`Filter by ${value}`}
                        onClick={() => setTag(tag === value ? null : value)}
                    >
                        #{value}
                    </button>
                ))}
            </div>
            <div className="seventwos-memory__usage" aria-label={formatUsage(usedBytes, limitBytes)}>
                <div style={{ width: `${Math.min((usedBytes / limitBytes) * 100, 100)}%` }} />
            </div>
            <p className="seventwos-memory__usage-label">
                {formatUsage(usedBytes, limitBytes)} used · Text-native files are searchable
            </p>
            <p className="seventwos-memory__upload-help" id="upload-requirements">
                TXT, MD, CSV, JSON, or text-native PDF · 10 MB maximum per file
            </p>
            <nav className="seventwos-memory__folders" aria-label="Document folders">
                <span className="seventwos-memory__folders-label">Folders</span>
                <button
                    type="button"
                    className={!folder ? "is-active" : ""}
                    aria-pressed={!folder}
                    onClick={() => setFolder(null)}
                >
                    All files <span>{documents.length}</span>
                </button>
                {folders.map((name) => (
                    <button
                        type="button"
                        key={name}
                        className={folder === name ? "is-active" : ""}
                        aria-pressed={folder === name}
                        onClick={() => setFolder(folder === name ? null : name)}
                    >
                        {name} <span>{documents.filter((item) => item.collection === name).length}</span>
                    </button>
                ))}
            </nav>
            {notice && (
                <p className="seventwos-memory__notice" role="status" aria-label="Upload notice">
                    {notice}
                </p>
            )}
            {preview && (
                <aside className="seventwos-memory__preview" aria-label={`Preview ${preview.title}`}>
                    <div>
                        <h3>{preview.title}</h3>
                        <button className="btn btn--ghost" type="button" onClick={() => setPreview(undefined)}>
                            <span className="btn__label">Close preview</span>
                        </button>
                    </div>
                    <p>{preview.body}</p>
                    <small>
                        {preview.collection} · {preview.owner}
                    </small>
                </aside>
            )}
            <div className="seventwos-memory__grid">
                <div>
                    <div className="seventwos-memory__section-heading">
                        <h3>Documents</h3>
                        <span>{visibleDocuments.length} shown</span>
                    </div>
                    <ul className="seventwos-memory__documents">
                        {visibleDocuments.map((item) => (
                            <li key={item.id} className={item.outdated ? "is-outdated" : ""}>
                                <div>
                                    <span className="seventwos-memory__kind">{item.kind}</span>
                                    <strong>{item.title}</strong>
                                    <div className="seventwos-memory__document-tags">
                                        {item.tags.map((value) => (
                                            <span key={value}>#{value}</span>
                                        ))}
                                    </div>
                                    <p>{item.summary}</p>
                                    <small>
                                        {item.collection} / {item.title} · {formatFileSize(item.sizeBytes)} · Updated{" "}
                                        {item.updatedAt}
                                    </small>
                                    {item.outdated && <span className="seventwos-memory__badge">Outdated</span>}
                                </div>
                                <div className="seventwos-memory__actions">
                                    <button
                                        type="button"
                                        className="btn btn--ghost"
                                        disabled={busy}
                                        onClick={() => void openPreview(item.id)}
                                    >
                                        <span className="btn__label">Preview</span>
                                    </button>
                                    <button
                                        type="button"
                                        className="btn btn--ghost"
                                        onClick={() => void mark(item.id, !item.outdated)}
                                        disabled={busy}
                                    >
                                        <span className="btn__label">
                                            {item.outdated ? "Restore" : "Mark outdated"}
                                        </span>
                                    </button>
                                    <button
                                        type="button"
                                        className="btn btn--ghost"
                                        disabled={busy}
                                        onClick={() => void remove(item)}
                                        aria-pressed={deletePending === item.id}
                                    >
                                        <span className="btn__label">
                                            {" "}
                                            {deletePending === item.id ? "Confirm delete" : "Delete"}
                                        </span>
                                    </button>
                                </div>
                            </li>
                        ))}
                    </ul>
                    {!loading && !loadError && visibleDocuments.length === 0 && (
                        <p className="seventwos-memory__empty">
                            {documents.length
                                ? "No documents match this view."
                                : "Add your first document to Files & Memory."}
                        </p>
                    )}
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
