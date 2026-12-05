/*
Copyright 2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import path from "node:path";
import { fileURLToPath } from "node:url";
import { type JsonObject } from "shared-types";

import { loadJsonFile } from "./utils.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RELEASE_APP_ID = "com.seventwos.workspace.desktop";

let buildConfig: BuildConfig;

interface BuildConfig {
    // Application User Model ID
    appId: string;
    // Protocol string used for OIDC callbacks
    protocol: string;
    // Subject name of the code signing cert used for Windows packages, if signed
    // used as a basis for the Tray GUID which must be rolled if the certificate changes.
    windowsCertSubjectName: string | undefined;
    themeServerUrl: string | undefined;
}

export function getBuildConfig(): BuildConfig {
    if (!buildConfig) {
        const packageJson = loadJsonFile(path.join(__dirname, "..", "package.json")) as JsonObject;
        buildConfig = {
            appId: (packageJson["electron_appId"] as string) || RELEASE_APP_ID,
            protocol: (packageJson["electron_protocol"] as string) || "seventwos-workspace",
            windowsCertSubjectName: packageJson["electron_windows_cert_sn"] as string,
            themeServerUrl: packageJson["electron_theme_server_url"] as string | undefined,
        };
    }

    return buildConfig;
}

export function allowsLegacyUserDataMigration(appId: string): boolean {
    return appId === RELEASE_APP_ID;
}
