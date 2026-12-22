/*
Copyright 2021-2024 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { type BrowserWindow } from "electron";

import { type AppLocalization } from "../language-helper.js";
import { type WhisperProgress, type WhisperStatus } from "../whisper.js";
import { type FactCheckItem, type FactCheckVerdict } from "../factcheck.js";
import { type FeedbackCategory, type FeedbackResult } from "../feedback.js";

// global type extensions need to use var for whatever reason
declare global {
    var mainWindow: BrowserWindow | null;
    var appQuitting: boolean;
    var appLocalization: AppLocalization;

    interface Window {
        electron: {
            submitFeedback(input: {
                category: FeedbackCategory;
                title: string;
                body: string;
                includeSystemDetails?: boolean;
            }): Promise<FeedbackResult>;
            factCheck: {
                verifyItem(item: FactCheckItem): Promise<FactCheckVerdict>;
            };
            whisper: {
                getStatus(): Promise<WhisperStatus>;
                ensureModel(): Promise<void>;
                transcribe(wav: ArrayBuffer | Uint8Array): Promise<{ text: string }>;
                cancel(): Promise<void>;
                deleteModel(): Promise<void>;
                onProgress(listener: (progress: WhisperProgress) => void): () => void;
            };
        };
    }
}
