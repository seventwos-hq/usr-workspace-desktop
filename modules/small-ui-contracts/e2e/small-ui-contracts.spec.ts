/*
Copyright 2026 Seventwos Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { test, expect } from "../../playwright/element-web-test";
import { CONFIG_KEY } from "../src/probe";
import type { SmallUiProbeSnapshot } from "../src/probe";

test.describe("small-ui-contracts", () => {
    test.use({
        displayName: "Small UI Probe",
        config: {
            [CONFIG_KEY]: {
                enabled: true,
            },
        },
    });

    test("proves restored profile and rendered room context through module APIs", async ({
        homeserver,
        page,
        user,
    }) => {
        const { room_id: roomId } = await homeserver.csApi.request<{ room_id: string }>(
            "POST",
            "/v3/createRoom",
            user.accessToken,
            { name: "Small UI contract room" },
        );

        await page.goto(`/#/room/${roomId}`);
        await expect
            .poll(async () =>
                page.evaluate(() =>
                    (
                        window as Window & {
                            __seventwosSmallUiProbe?: {
                                getSnapshot(): SmallUiProbeSnapshot;
                            };
                        }
                    ).__seventwosSmallUiProbe?.getSnapshot(),
                ),
            )
            .toMatchObject({
                contractVersion: "seventwos.small-ui.contract/v1",
                session: {
                    source: "profile",
                    userId: user.userId,
                    profileUserId: user.userId,
                    credentialPresence: {
                        accessToken: false,
                        refreshToken: false,
                    },
                },
                room: {
                    roomId,
                    resolved: true,
                    name: "Small UI contract room",
                },
                themeSignatureValid: true,
            });

        const serialized = await page.evaluate(() => JSON.stringify(window.__seventwosSmallUiProbe?.getSnapshot()));
        expect(serialized).not.toContain(user.accessToken);
    });
});
