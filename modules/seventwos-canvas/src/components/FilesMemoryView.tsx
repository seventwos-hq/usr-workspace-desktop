/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import {
    MemoryStore,
    MockMemoryAdapter,
    type MemoryAdapter,
    type MemoryDocument,
    type MemoryTier,
    type VaultAnswer,
} from "../files/MemoryAdapter";
interface Props {
    tier?: MemoryTier;
    adapter?: MemoryAdapter;
}
const DEFAULT_ADAPTER = new MockMemoryAdapter();
export function FilesMemoryView({ tier = "small", adapter = DEFAULT_ADAPTER }: Props): ReactNode {
    const [store] = useState(() => new MemoryStore(adapter));
    const [documents, setDocuments] = useState<MemoryDocument[]>([]);
    const [selectedId, setSelectedId] = useState<string>();
    const [collection, setCollection] = useState("All");
    const [tag, setTag] = useState("All tags");
    const [qaOpen, setQaOpen] = useState(false);
    const [question, setQuestion] = useState("");
    const [answer, setAnswer] = useState<VaultAnswer>();
    useEffect(() => {
        void store.load().then(() => {
            setDocuments(store.documents);
            setSelectedId(store.documents[0]?.id);
        });
    }, [store]);
    const selected = documents.find((item) => item.id === selectedId);
    const collections = ["All", ...new Set(documents.map((item) => item.collection))];
    const tags = ["All tags", ...new Set(documents.flatMap((item) => item.tags))];
    const visible = useMemo(
        () =>
            documents.filter(
                (item) =>
                    (collection === "All" || item.collection === collection) &&
                    (tag === "All tags" || item.tags.includes(tag)),
            ),
        [collection, documents, tag],
    );
    const ask = async (event: FormEvent): Promise<void> => {
        event.preventDefault();
        if (question.trim()) setAnswer(await store.ask(collection, question));
    };
    if (tier === "small")
        return (
            <section className="memory-small" aria-label="Files and Memory">
                <header>
                    <p>WORKSPACE</p>
                    <h1>Files &amp; Memory</h1>
                    <span>Text-native knowledge, ready to recall.</span>
                </header>
                <div className="memory-small__toolbar">
                    <label>
                        <span>Search memory</span>
                        <input placeholder="Search files and notes" />
                    </label>
                    <button type="button">Add file</button>
                </div>
                <div className="memory-small__content">
                    <nav aria-label="Recent files">
                        {visible.map((item) => (
                            <button
                                type="button"
                                key={item.id}
                                aria-pressed={selectedId === item.id}
                                onClick={() => setSelectedId(item.id)}
                            >
                                <span className="memory-file__icon" aria-hidden="true">
                                    {item.kind === "image" ? "▧" : item.kind === "spreadsheet" ? "▦" : "▤"}
                                </span>
                                <span>
                                    <strong>{item.title}</strong>
                                    <small>
                                        {item.collection} · {item.updatedAt}
                                    </small>
                                </span>
                                <i>{item.textNative ? "Text ready" : "OCR needed"}</i>
                            </button>
                        ))}
                    </nav>
                    {selected && (
                        <article className="memory-document">
                            <span className="memory-document__type">
                                {selected.kind.toUpperCase()} · VERSION {selected.version}
                            </span>
                            <h2>{selected.title}</h2>
                            <p>{selected.summary}</p>
                            {selected.textNative ? (
                                <div className="memory-document__preview">{selected.body}</div>
                            ) : (
                                <div className="ocr-gate">
                                    <b>Paid OCR</b>
                                    <h3>Make scanned files searchable</h3>
                                    <p>Unlock text extraction and answers for image-native documents.</p>
                                    <button type="button">Unlock Paid OCR</button>
                                </div>
                            )}
                        </article>
                    )}
                </div>
            </section>
        );
    return (
        <section className="vault" aria-label="Vault">
            <aside className="vault__collections">
                <span className="vault__eyebrow">COLLECTIONS</span>
                <h2>Vault</h2>
                {collections.map((item) => (
                    <button
                        type="button"
                        key={item}
                        aria-pressed={collection === item}
                        onClick={() => setCollection(item)}
                    >
                        <span>{item}</span>
                        <small>
                            {item === "All"
                                ? documents.length
                                : documents.filter((doc) => doc.collection === item).length}
                        </small>
                    </button>
                ))}
                <button className="vault__new" type="button">
                    + New collection
                </button>
            </aside>
            <div className="vault__main">
                <header>
                    <div>
                        <span className="vault__eyebrow">MEDIUM · DOCUMENT MEMORY</span>
                        <h1>{collection === "All" ? "All documents" : collection}</h1>
                    </div>
                    <button type="button" className="vault__ask" onClick={() => setQaOpen(true)}>
                        ✦ Ask Vault
                    </button>
                </header>
                <div className="vault__filters">
                    <label>
                        <span>Search</span>
                        <input placeholder="Search this vault" />
                    </label>
                    <label>
                        <span>Tag</span>
                        <select value={tag} onChange={(event) => setTag(event.target.value)}>
                            {tags.map((item) => (
                                <option key={item}>{item}</option>
                            ))}
                        </select>
                    </label>
                    <span>{visible.length} documents</span>
                </div>
                <div className="vault__documents">
                    {visible.map((item) => (
                        <button
                            type="button"
                            className="vault__document"
                            key={item.id}
                            onClick={() => setSelectedId(item.id)}
                        >
                            <div className="vault__document-icon" aria-hidden="true">
                                {item.kind === "spreadsheet" ? "▦" : "▤"}
                            </div>
                            <div>
                                <strong>{item.title}</strong>
                                <p>{item.summary}</p>
                                <div className="vault__tags">
                                    {item.tags.map((value) => (
                                        <span key={value}>{value}</span>
                                    ))}
                                </div>
                            </div>
                            <div>
                                <span className={item.supersededBy ? "badge badge--superseded" : "badge"}>
                                    {item.supersededBy ? "Superseded" : `v${item.version}`}
                                </span>
                                <small>
                                    {item.owner} · {item.updatedAt}
                                </small>
                            </div>
                        </button>
                    ))}
                </div>
                {selected && (
                    <aside className="vault__preview">
                        <div>
                            <span className="vault__eyebrow">DOCUMENT PREVIEW</span>
                            <button
                                type="button"
                                aria-label="Close document preview"
                                onClick={() => setSelectedId(undefined)}
                            >
                                ×
                            </button>
                        </div>
                        <h2>{selected.title}</h2>
                        {selected.supersededBy && <span className="badge badge--superseded">Superseded</span>}
                        <p>{selected.body || "This image-native file requires Paid OCR before it can be searched."}</p>
                        <dl>
                            <div>
                                <dt>Version</dt>
                                <dd>{selected.version}</dd>
                            </div>
                            <div>
                                <dt>Collection</dt>
                                <dd>{selected.collection}</dd>
                            </div>
                            <div>
                                <dt>Owner</dt>
                                <dd>{selected.owner}</dd>
                            </div>
                        </dl>
                    </aside>
                )}
            </div>
            {qaOpen && (
                <aside className="vault-qa" aria-label="Ask Vault">
                    <header>
                        <div>
                            <span className="vault__eyebrow">GROUNDED ANSWERS</span>
                            <h2>Ask Vault</h2>
                        </div>
                        <button type="button" aria-label="Close Q and A" onClick={() => setQaOpen(false)}>
                            ×
                        </button>
                    </header>
                    <p>
                        Ask across {collection === "All" ? "your workspace" : collection}. Answers cite the documents
                        used.
                    </p>
                    <form onSubmit={ask}>
                        <label htmlFor="vault-question">Ask a question</label>
                        <textarea
                            id="vault-question"
                            value={question}
                            onChange={(event) => setQuestion(event.target.value)}
                            placeholder="What changed in the launch plan?"
                        />
                        <button type="submit">Ask</button>
                    </form>
                    {answer && (
                        <div className="vault-qa__answer">
                            <b>Vault answer</b>
                            <p>{answer.answer}</p>
                            <small>Sources: {answer.sourceIds.join(", ")}</small>
                        </div>
                    )}
                    <small className="vault-qa__privacy">Only documents in your workspace are used.</small>
                </aside>
            )}
        </section>
    );
}
export default FilesMemoryView;
