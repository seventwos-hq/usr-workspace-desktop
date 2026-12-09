/*
Copyright 2026 Seventwos Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it } from "vitest";
import {
    agentActionFixtures,
    filesAndMemoryStateFixtures,
    sequencerConflictFixtures,
    SMALL_UI_CONTRACT_VERSION,
    webAccessStateFixtures,
} from "./contracts";
import { signedThemeEnvelope, type SignedThemeEnvelope, verifySignedThemeEnvelope } from "./themeEnvelope";

describe("Small UI contract fixtures", () => {
    it("freezes the expected discriminators and version", () => {
        expect(SMALL_UI_CONTRACT_VERSION).toBe("seventwos.small-ui.contract/v1");
        expect(agentActionFixtures).toEqual([
            {
                id: "action-attach-file",
                action: "attach-file",
                roomId: "!small-ui:example.test",
                fileId: "file/brief-1",
            },
            {
                id: "action-recall-memory",
                action: "recall-memory",
                roomId: "!small-ui:example.test",
                query: "current decision",
            },
            {
                id: "action-request-web",
                action: "request-web-access",
                roomId: "!small-ui:example.test",
                url: "https://example.test/reference",
            },
            {
                id: "action-send-message",
                action: "send-room-message",
                roomId: "!small-ui:example.test",
                body: "Probe complete.",
            },
        ]);
    });

    it("freezes task versus Plan conflict precedence", () => {
        expect(sequencerConflictFixtures).toEqual([
            {
                name: "running task rejects proposed Plan",
                active: { kind: "task", id: "task-running", status: "running" },
                requested: { kind: "plan", id: "plan-proposed", status: "proposed" },
                outcome: "reject-requested",
                winner: "task",
                reason: "active-task-wins",
            },
            {
                name: "explicit task supersedes active Plan",
                active: { kind: "plan", id: "plan-active", status: "active" },
                requested: { kind: "task", id: "task-explicit", status: "running" },
                outcome: "accept-requested",
                winner: "task",
                reason: "explicit-task-supersedes-plan",
            },
        ]);
    });

    it("covers every Files & Memory and WebAccess state", () => {
        expect(filesAndMemoryStateFixtures).toEqual([
            { state: "hidden", reason: "not-requested" },
            { state: "empty" },
            { state: "indexing", progress: 0.42 },
            { state: "ready", fileCount: 3, memoryCount: 2 },
            { state: "blocked", reason: "permission" },
        ]);
        expect(webAccessStateFixtures).toEqual([
            { state: "off", reason: "configuration" },
            { state: "approval-required", reason: "external-network" },
            { state: "ready" },
            { state: "blocked", reason: "allowlist" },
            { state: "error", reason: "unavailable" },
        ]);
    });

    it("verifies the frozen signed theme envelope", async () => {
        await expect(verifySignedThemeEnvelope(signedThemeEnvelope)).resolves.toBe(true);
    });

    it("rejects a tampered theme payload", async () => {
        const tampered = structuredClone(signedThemeEnvelope) as SignedThemeEnvelope;
        tampered.payload.colors.accent = "#ff0000";

        await expect(verifySignedThemeEnvelope(tampered)).resolves.toBe(false);
    });

    it("rejects a malformed signature instead of accepting a wrong result", async () => {
        const malformed = {
            ...signedThemeEnvelope,
            signature: "not-a-signature",
        } as SignedThemeEnvelope;

        await expect(verifySignedThemeEnvelope(malformed)).resolves.toBe(false);
    });
});
