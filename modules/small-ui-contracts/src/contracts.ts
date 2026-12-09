/*
Copyright 2026 Seventwos Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { signedThemeEnvelope } from "./themeEnvelope";

export const SMALL_UI_CONTRACT_VERSION = "seventwos.small-ui.contract/v1" as const;

export type AgentAction =
    | {
          id: string;
          action: "attach-file";
          roomId: string;
          fileId: string;
      }
    | {
          id: string;
          action: "recall-memory";
          roomId: string;
          query: string;
      }
    | {
          id: string;
          action: "request-web-access";
          roomId: string;
          url: string;
      }
    | {
          id: string;
          action: "send-room-message";
          roomId: string;
          body: string;
      };

export const agentActionFixtures = [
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
] as const satisfies readonly AgentAction[];

export type SequencerItem =
    | {
          kind: "task";
          id: string;
          status: "running" | "completed";
      }
    | {
          kind: "plan";
          id: string;
          status: "proposed" | "active" | "superseded";
      };

export interface SequencerConflictFixture {
    name: string;
    active: SequencerItem;
    requested: SequencerItem;
    outcome: "accept-requested" | "reject-requested";
    winner: "task" | "plan";
    reason: "active-task-wins" | "explicit-task-supersedes-plan";
}

export const sequencerConflictFixtures = [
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
] as const satisfies readonly SequencerConflictFixture[];

export type FilesAndMemoryState =
    | { state: "hidden"; reason: "not-requested" }
    | { state: "empty" }
    | { state: "indexing"; progress: number }
    | { state: "ready"; fileCount: number; memoryCount: number }
    | { state: "blocked"; reason: "permission" | "policy" };

export const filesAndMemoryStateFixtures = [
    { state: "hidden", reason: "not-requested" },
    { state: "empty" },
    { state: "indexing", progress: 0.42 },
    { state: "ready", fileCount: 3, memoryCount: 2 },
    { state: "blocked", reason: "permission" },
] as const satisfies readonly FilesAndMemoryState[];

export type WebAccessState =
    | { state: "off"; reason: "configuration" }
    | { state: "approval-required"; reason: "external-network" }
    | { state: "ready" }
    | { state: "blocked"; reason: "policy" | "allowlist" }
    | { state: "error"; reason: "unavailable" };

export const webAccessStateFixtures = [
    { state: "off", reason: "configuration" },
    { state: "approval-required", reason: "external-network" },
    { state: "ready" },
    { state: "blocked", reason: "allowlist" },
    { state: "error", reason: "unavailable" },
] as const satisfies readonly WebAccessState[];

export const smallUiContractFixtures = {
    contractVersion: SMALL_UI_CONTRACT_VERSION,
    agentActions: agentActionFixtures,
    sequencerConflicts: sequencerConflictFixtures,
    filesAndMemoryStates: filesAndMemoryStateFixtures,
    webAccessStates: webAccessStateFixtures,
    signedThemeEnvelope,
} as const;
