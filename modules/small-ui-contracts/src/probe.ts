/*
Copyright 2026 Seventwos Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { createElement } from "react";
import type { AccountAuthInfo, Api, Module, Profile, Room } from "@element-hq/element-web-module-api";
import { smallUiContractFixtures, SMALL_UI_CONTRACT_VERSION } from "./contracts";
import { verifySignedThemeEnvelope } from "./themeEnvelope";

export const CONFIG_KEY = "org.seventwos.small-ui-contracts";

declare module "@element-hq/element-web-module-api" {
    export interface Config {
        [CONFIG_KEY]: {
            enabled: boolean;
        };
    }
}

export interface SessionProbeContext {
    source: "profile" | "wrapped-login" | "unavailable";
    userId?: string;
    deviceId?: string;
    homeserverUrl?: string;
    profileUserId?: string;
    profileDisplayName?: string;
    profileCorrelated?: boolean;
    credentialPresence: {
        accessToken: boolean;
        refreshToken: boolean;
    };
}

export interface RoomProbeContext {
    roomId: string;
    resolved: boolean;
    name?: string;
    lastActiveTimestamp?: number;
}

export interface SmallUiProbeSnapshot {
    contractVersion: typeof SMALL_UI_CONTRACT_VERSION;
    session: SessionProbeContext;
    room?: RoomProbeContext;
    themeSignatureValid: boolean;
    fixtures: typeof smallUiContractFixtures;
}

export interface SmallUiProbeGlobal {
    getSnapshot(): SmallUiProbeSnapshot;
}

declare global {
    interface Window {
        __seventwosSmallUiProbe?: SmallUiProbeGlobal;
    }
}

function clone<T>(value: T): T {
    return structuredClone(value);
}

export class SmallUiContractsModule implements Module {
    public static readonly moduleApiVersion = "^2.0.0";

    private snapshot: SmallUiProbeSnapshot = {
        contractVersion: SMALL_UI_CONTRACT_VERSION,
        session: {
            source: "unavailable",
            credentialPresence: {
                accessToken: false,
                refreshToken: false,
            },
        },
        themeSignatureValid: false,
        fixtures: smallUiContractFixtures,
    };

    public constructor(private readonly api: Api) {}

    public async load(): Promise<void> {
        const rawConfig = this.api.config.get(CONFIG_KEY);
        if (!rawConfig) {
            return;
        }
        if (
            typeof rawConfig !== "object" ||
            Array.isArray(rawConfig) ||
            !("enabled" in rawConfig) ||
            rawConfig.enabled !== true
        ) {
            throw new Error("Small UI contract probe must be explicitly enabled with { enabled: true }.");
        }

        this.snapshot.themeSignatureValid = await verifySignedThemeEnvelope(
            smallUiContractFixtures.signedThemeEnvelope,
        );
        if (!this.snapshot.themeSignatureValid) {
            throw new Error("The frozen Small UI theme fixture signature is invalid.");
        }

        this.api.customComponents.registerLoginComponent((props, OriginalComponent) => {
            return createElement(OriginalComponent, {
                ...props,
                onLoggedIn: (account: AccountAuthInfo): void => {
                    this.recordLogin(account);
                    props.onLoggedIn(account);
                },
            });
        });

        this.api.profile.watch((profile) => this.recordProfile(profile));
        this.recordProfile(this.api.profile.value);

        this.api.extras.addRoomHeaderButtonCallback((roomId) => {
            this.recordRoom(roomId, this.api.client.getRoom(roomId));
            return undefined;
        });

        if (typeof window !== "undefined") {
            window.__seventwosSmallUiProbe = {
                getSnapshot: () => this.getSnapshot(),
            };
        }
    }

    public getSnapshot(): SmallUiProbeSnapshot {
        return clone(this.snapshot);
    }

    public recordLogin(account: AccountAuthInfo): void {
        this.snapshot.session = {
            source: "wrapped-login",
            userId: account.userId,
            deviceId: account.deviceId,
            homeserverUrl: account.homeserverUrl,
            profileUserId: this.snapshot.session.profileUserId,
            profileDisplayName: this.snapshot.session.profileDisplayName,
            profileCorrelated: this.snapshot.session.profileUserId === account.userId,
            credentialPresence: {
                accessToken: Boolean(account.accessToken),
                refreshToken: Boolean(account.refreshToken),
            },
        };
    }

    public recordProfile(profile: Profile): void {
        const login = this.snapshot.session.source === "wrapped-login" ? this.snapshot.session : undefined;

        if (!profile.userId) {
            this.snapshot.session = {
                source: "unavailable",
                credentialPresence: {
                    accessToken: false,
                    refreshToken: false,
                },
            };
            return;
        }

        if (login?.userId === profile.userId) {
            this.snapshot.session = {
                ...login,
                profileUserId: profile.userId,
                profileDisplayName: profile.displayName,
                profileCorrelated: true,
            };
            return;
        }

        this.snapshot.session = {
            source: "profile",
            userId: profile.userId,
            profileUserId: profile.userId,
            profileDisplayName: profile.displayName,
            profileCorrelated: login ? false : undefined,
            credentialPresence: {
                accessToken: false,
                refreshToken: false,
            },
        };
    }

    public recordRoom(roomId: string, room: Room | null): void {
        this.snapshot.room = room
            ? {
                  roomId,
                  resolved: true,
                  name: room.name.value,
                  lastActiveTimestamp: room.getLastActiveTimestamp(),
              }
            : {
                  roomId,
                  resolved: false,
              };
    }
}
