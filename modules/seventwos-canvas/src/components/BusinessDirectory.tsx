/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { useState, type ReactNode } from "react";
import type { CanvasTier } from "../registry/CanvasTabRegistry";

export type DirectorySection = "Overview" | "Service" | "Organisation" | "Expertise" | "Deliverables" | "Process";
export interface DirectoryService {
    readonly id: string;
    readonly name: string;
    readonly category: string;
    readonly summary: string;
    readonly organisation: { name: string; location: string; size: string };
    readonly expertise: readonly string[];
    readonly deliverables: readonly string[];
    readonly process: readonly string[];
    readonly responseTime: string;
}

export const businessDirectoryFixture: readonly DirectoryService[] = [
    {
        id: "northstar-governance",
        name: "AI governance readiness",
        category: "Governance & risk",
        summary:
            "A practical readiness review that turns AI policy, ownership and controls into an accountable rollout plan.",
        organisation: { name: "Northstar Advisory", location: "London, UK", size: "12 specialists" },
        expertise: ["AI governance", "Risk controls", "Executive facilitation"],
        deliverables: ["Readiness scorecard", "Governance map", "90-day action plan"],
        process: ["Private intake", "Working session", "Review & handover"],
        responseTime: "2 working days",
    },
    {
        id: "fieldwork-operations",
        name: "Workflow discovery sprint",
        category: "Operations",
        summary:
            "A focused discovery sprint for teams who want a smaller, safer first workflow before scaling automation.",
        organisation: { name: "Fieldwork Partners", location: "Manchester, UK", size: "8 specialists" },
        expertise: ["Service design", "Process mapping", "Change delivery"],
        deliverables: ["Current-state map", "Prioritised opportunities", "Pilot brief"],
        process: ["Team interviews", "Co-design workshop", "Pilot decision"],
        responseTime: "1 working day",
    },
];

const sections: readonly DirectorySection[] = [
    "Overview",
    "Service",
    "Organisation",
    "Expertise",
    "Deliverables",
    "Process",
];
export function isDirectoryTierEnabled(tier: CanvasTier): boolean {
    return tier !== "small";
}

export interface BusinessDirectoryProps {
    tier: CanvasTier;
    services?: readonly DirectoryService[];
    initialContext?: string;
}

export function BusinessDirectory({
    tier,
    services = businessDirectoryFixture,
    initialContext = "",
}: BusinessDirectoryProps): ReactNode {
    const [selectedId, setSelectedId] = useState(services[0]?.id);
    const [section, setSection] = useState<DirectorySection>("Overview");
    const [context, setContext] = useState(initialContext);
    const [savedContext, setSavedContext] = useState(initialContext);
    const [requested, setRequested] = useState(false);
    const service = services.find((item) => item.id === selectedId) ?? services[0];

    if (!isDirectoryTierEnabled(tier)) {
        return (
            <section className="seventwos-directory__off" aria-label="Business Directory unavailable">
                <span className="seventwos-directory__eyebrow">Business Directory</span>
                <h1>Directory is off for Small</h1>
                <p>Upgrade when your workspace is ready to discover services and share context privately.</p>
            </section>
        );
    }
    if (!service) return <section className="seventwos-directory__off">No services are available.</section>;

    const detail = (() => {
        switch (section) {
            case "Service":
                return <p>{service.summary}</p>;
            case "Organisation":
                return (
                    <dl>
                        <div>
                            <dt>Organisation</dt>
                            <dd>{service.organisation.name}</dd>
                        </div>
                        <div>
                            <dt>Location</dt>
                            <dd>{service.organisation.location}</dd>
                        </div>
                        <div>
                            <dt>Team</dt>
                            <dd>{service.organisation.size}</dd>
                        </div>
                    </dl>
                );
            case "Expertise":
                return (
                    <ul>
                        {service.expertise.map((item) => (
                            <li key={item}>{item}</li>
                        ))}
                    </ul>
                );
            case "Deliverables":
                return (
                    <ul>
                        {service.deliverables.map((item) => (
                            <li key={item}>{item}</li>
                        ))}
                    </ul>
                );
            case "Process":
                return (
                    <ol>
                        {service.process.map((item) => (
                            <li key={item}>{item}</li>
                        ))}
                    </ol>
                );
            default:
                return (
                    <>
                        <p>{service.summary}</p>
                        <dl>
                            <div>
                                <dt>Typical response</dt>
                                <dd>{service.responseTime}</dd>
                            </div>
                            <div>
                                <dt>Provider</dt>
                                <dd>{service.organisation.name}</dd>
                            </div>
                        </dl>
                    </>
                );
        }
    })();

    return (
        <section className="seventwos-directory" aria-label="Business Directory">
            <header className="seventwos-directory__header">
                <div>
                    <span className="seventwos-directory__eyebrow">Business Directory</span>
                    <h1>Find focused expertise</h1>
                    <p>Private introductions for the work in front of you.</p>
                </div>
                <span className="seventwos-directory__tier">{tier[0].toUpperCase() + tier.slice(1)}</span>
            </header>
            <div className="seventwos-directory__grid">
                <nav className="seventwos-directory__list" aria-label="Available services">
                    {services.map((item) => (
                        <button
                            type="button"
                            key={item.id}
                            aria-pressed={item.id === service.id}
                            onClick={() => {
                                setSelectedId(item.id);
                                setRequested(false);
                            }}
                        >
                            <span>{item.category}</span>
                            <strong>{item.name}</strong>
                            <small>{item.organisation.name}</small>
                        </button>
                    ))}
                </nav>
                <article className="seventwos-directory__detail">
                    <nav className="seventwos-directory__sections" aria-label="Service details">
                        {sections.map((item) => (
                            <button
                                type="button"
                                key={item}
                                aria-pressed={section === item}
                                onClick={() => setSection(item)}
                            >
                                {item}
                            </button>
                        ))}
                    </nav>
                    <div className="seventwos-directory__copy">
                        <span className="seventwos-directory__eyebrow">{section}</span>
                        <h2>{service.name}</h2>
                        {detail}
                    </div>
                    <button
                        className="seventwos-directory__request"
                        type="button"
                        onClick={() => setRequested(true)}
                        disabled={requested}
                    >
                        {requested ? "Room request saved locally" : "Request an isolated room"}
                    </button>
                    {requested && (
                        <p className="seventwos-directory__notice" role="status">
                            No request was sent. This mock creates a private room request state in this view only.
                        </p>
                    )}
                </article>
            </div>
            <aside className="seventwos-directory__context" aria-label="Private Context Draft">
                <div>
                    <span className="seventwos-directory__eyebrow">Private Context Draft</span>
                    <h2>What should the provider know?</h2>
                    <p>Visible only in this local draft. It is not shared with a room or the directory.</p>
                </div>
                <label>
                    Draft context
                    <textarea
                        value={context}
                        onChange={(event) => setContext(event.target.value)}
                        placeholder="Describe the outcome, constraints and useful context…"
                    />
                </label>
                <div className="seventwos-directory__context-actions">
                    <button type="button" onClick={() => setSavedContext(context)} disabled={context === savedContext}>
                        {context === savedContext ? "Saved privately" : "Save private draft"}
                    </button>
                    <button
                        type="button"
                        onClick={() => {
                            setContext(savedContext);
                        }}
                    >
                        Discard changes
                    </button>
                </div>
            </aside>
        </section>
    );
}

export default BusinessDirectory;
