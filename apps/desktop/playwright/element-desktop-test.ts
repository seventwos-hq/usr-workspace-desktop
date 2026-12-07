/*
Copyright 2024 New Vector Ltd.
Copyright 2023 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { _electron as electron, test as base, expect as baseExpect, type ElectronApplication } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { PassThrough } from "node:stream";

/**
 * A PassThrough stream that captures all data written to it.
 */
class CapturedPassThrough extends PassThrough {
    private _chunks: Buffer[] = [];
    private _waiters: Array<() => void> = [];
    private _sync?: () => Promise<void>;

    public constructor() {
        super();
        super.on("data", this.onData);
    }

    private onData = (chunk: Buffer): void => {
        this._chunks.push(chunk);
        for (const waiter of this._waiters.splice(0)) waiter();
    };

    public get data(): Buffer {
        return Buffer.concat(this._chunks);
    }

    public setSync(sync: () => Promise<void>): void {
        this._sync = sync;
    }

    public async waitFor(text: string, timeout = 5_000): Promise<void> {
        await this._sync?.();
        if (this.data.includes(text)) return;

        await new Promise<void>((resolve, reject) => {
            const finish = (): void => {
                clearTimeout(timer);
                this._waiters = this._waiters.filter((waiter) => waiter !== finish);
            };
            const check = (): void => {
                if (!this.data.includes(text)) return;
                finish();
                resolve();
            };
            const timer = setTimeout(() => {
                finish();
                reject(new Error(`Timed out waiting for ${JSON.stringify(text)} in captured output`));
            }, timeout);
            this._waiters.push(check);
        });
    }
}

interface Fixtures {
    app: ElectronApplication;
    tmpDir: string;
    extraEnv: Record<string, string>;
    extraArgs: string[];

    // Utilities to capture stdout and stderr for tests to make assertions against
    stdout: CapturedPassThrough;
    stderr: CapturedPassThrough;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const test = base.extend<Fixtures>({
    extraEnv: {},
    extraArgs: [],

    stdout: async ({}, use) => {
        await use(new CapturedPassThrough());
    },
    stderr: async ({}, use) => {
        await use(new CapturedPassThrough());
    },

    tmpDir: async ({}, use) => {
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "element-desktop-tests-"));
        await use(tmpDir);
        await fs.rm(tmpDir, { recursive: true });
    },
    app: async ({ tmpDir, extraEnv, extraArgs, stdout, stderr }, use) => {
        const stdoutPath = path.join(tmpDir, "electron-stdout.log");
        const stderrPath = path.join(tmpDir, "electron-stderr.log");
        const captureModulePath = path.join(tmpDir, "capture-electron-output.cjs");

        await fs.writeFile(
            captureModulePath,
            `const fs = require("node:fs");
for (const [stream, outputPath] of [[process.stdout, ${JSON.stringify(stdoutPath)}], [process.stderr, ${JSON.stringify(stderrPath)}]]) {
    const write = stream.write.bind(stream);
    stream.write = (chunk, ...args) => {
        fs.appendFileSync(outputPath, chunk);
        return write(chunk, ...args);
    };
}
`,
        );

        const args = ["--profile-dir", tmpDir, ...extraArgs];

        if (process.env.GITHUB_ACTIONS) {
            args.push("--disable-gpu");

            if (process.platform === "linux") {
                if (process.getuid() === 0) {
                    args.push("--no-sandbox");
                }

                // GitHub Actions hosted runner lacks dbus and a compatible keyring, so we need to force plaintext storage
                args.push("--storage-mode", "force-plaintext");
            } else if (process.platform === "darwin") {
                // GitHub Actions hosted runner has no working default keychain, so allow plaintext storage
                args.push("--storage-mode", "allow-plaintext");
            }
        }

        const executablePath = process.env["ELEMENT_DESKTOP_EXECUTABLE"];
        let launchExecutablePath = executablePath;
        if (executablePath && process.platform !== "win32") {
            launchExecutablePath = path.join(tmpDir, "capture-electron-output.sh");
            await fs.writeFile(
                launchExecutablePath,
                `#!/usr/bin/env bash
set -o pipefail
"$ELEMENT_DESKTOP_CAPTURE_EXECUTABLE" "$@" > >(tee -a "$ELEMENT_DESKTOP_CAPTURE_STDOUT" >&1) 2> >(tee -a "$ELEMENT_DESKTOP_CAPTURE_STDERR" >&2)
status=$?
wait
exit "$status"
`,
                { mode: 0o700 },
            );
        }

        if (!executablePath) {
            // Unpackaged mode testing
            args.unshift(path.join(__dirname, "..", "lib", "electron-main.js"));
        }

        console.log(`Launching '${launchExecutablePath || "electron"}' with args ${args.join(" ")}`);

        const app = await electron.launch({
            env: {
                ...process.env,
                ...extraEnv,
                ELEMENT_DESKTOP_CAPTURE_EXECUTABLE: executablePath,
                ELEMENT_DESKTOP_CAPTURE_STDOUT: stdoutPath,
                ELEMENT_DESKTOP_CAPTURE_STDERR: stderrPath,
                NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require=${captureModulePath}`].filter(Boolean).join(" "),
            },
            executablePath: launchExecutablePath,
            args,
        });

        app.process().stdout.pipe(process.stdout);
        app.process().stderr.pipe(process.stderr);

        const offsets = new Map<string, number>();
        const syncCapturedOutput = async (): Promise<void> => {
            for (const [outputPath, stream] of [
                [stdoutPath, stdout],
                [stderrPath, stderr],
            ] as const) {
                const current = await fs.readFile(outputPath).catch(() => Buffer.alloc(0));
                const offset = offsets.get(outputPath) ?? 0;
                stream.write(current.subarray(offset));
                offsets.set(outputPath, current.length);
            }
        };
        stdout.setSync(syncCapturedOutput);
        stderr.setSync(syncCapturedOutput);

        await syncCapturedOutput();
        await app.firstWindow();

        // Block matrix.org access to ensure consistent tests
        const context = app.context();
        await context.route("https://matrix.org/**", async (route) => {
            await route.abort();
        });

        try {
            await use(app);
        } finally {
            await app.close().catch((e) => {
                console.error(e);
            });
            await syncCapturedOutput();
        }
    },
    page: async ({ app }, use) => {
        const window = await app.firstWindow();
        await use(window);
    },
});

export const expect = baseExpect;
