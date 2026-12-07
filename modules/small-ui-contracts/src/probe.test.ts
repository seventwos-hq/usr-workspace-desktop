/*
Copyright 2026 Seventwos Ltd.

SPDX-License-Identifier: AGPL-3.0-only
Please see LICENSE files in the repository root for full details.
*/

import { type ComponentType, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type {
    AccountAuthInfo,
    Api,
    CustomLoginComponentProps,
    CustomLoginRenderFunction,
    Profile,
    Room,
} from "@element-hq/element-web-module-api";
import { CONFIG_KEY, SmallUiContractsModule } from "./probe";

const roomId = "!probe:example.test";
const account: AccountAuthInfo = {
    userId: "@probe:example.test",
    deviceId: "DEVICE",
    accessToken: "secret-access-token",
    refreshToken: "secret-refresh-token",
    homeserverUrl: "https://matrix.example.test",
};

class TestWatchable<T> {
    public constructor(private currentValue: T) {}

    private readonly listeners = new Set<(value: T) => void>();

    public get value(): T {
        return this.currentValue;
    }

    public set value(value: T) {
        this.currentValue = value;
        for (const listener of this.listeners) {
            listener(value);
        }
    }

    public watch(listener: (value: T) => void): void {
        this.listeners.add(listener);
    }

    public unwatch(listener: (value: T) => void): void {
        this.listeners.delete(listener);
    }
}

function makeApi(config: unknown = { enabled: true }) {
    let loginRenderer: CustomLoginRenderFunction | undefined;
    let roomCallback: ((roomId: string) => React.JSX.Element | undefined) | undefined;
    const profile = new TestWatchable<Profile>({});
    const room: Room = {
        id: roomId,
        name: new TestWatchable("Probe room") as unknown as Room["name"],
        getLastActiveTimestamp: () => 1234,
    };

    const api = {
        config: {
            get: vi.fn((key?: string) => (key === CONFIG_KEY ? config : {})),
        },
        customComponents: {
            registerLoginComponent: vi.fn((renderer: CustomLoginRenderFunction) => {
                loginRenderer = renderer;
            }),
        },
        profile,
        extras: {
            addRoomHeaderButtonCallback: vi.fn((callback: (roomId: string) => React.JSX.Element | undefined) => {
                roomCallback = callback;
            }),
        },
        client: {
            getRoom: vi.fn(() => room),
        },
    } as unknown as Api;

    return {
        api,
        profile,
        getLoginRenderer: () => loginRenderer,
        getRoomCallback: () => roomCallback,
        room,
    };
}

describe("SmallUiContractsModule", () => {
    it("does not register hooks without explicit configuration", async () => {
        const { api } = makeApi(null);
        const module = new SmallUiContractsModule(api);

        await module.load();

        expect(api.customComponents.registerLoginComponent).not.toHaveBeenCalled();
        expect(api.extras.addRoomHeaderButtonCallback).not.toHaveBeenCalled();
    });

    it("wraps and forwards the structured login exchange without retaining tokens", async () => {
        const { api, getLoginRenderer } = makeApi();
        const module = new SmallUiContractsModule(api);
        const onLoggedIn = vi.fn();
        const OriginalComponent: ComponentType<CustomLoginComponentProps> = () => null;

        await module.load();
        const renderer = getLoginRenderer();
        expect(renderer).toBeDefined();

        const element = renderer!(
            {
                serverConfig: { hsUrl: account.homeserverUrl, hsName: "Probe" },
                onLoggedIn,
                onServerConfigChange: vi.fn(),
            },
            OriginalComponent as (props: CustomLoginComponentProps) => React.JSX.Element,
        ) as ReactElement<CustomLoginComponentProps>;

        element.props.onLoggedIn(account);

        expect(onLoggedIn).toHaveBeenCalledOnce();
        expect(onLoggedIn).toHaveBeenCalledWith(account);
        expect(module.getSnapshot().session).toMatchObject({
            source: "wrapped-login",
            userId: account.userId,
            deviceId: account.deviceId,
            homeserverUrl: account.homeserverUrl,
            profileCorrelated: false,
            credentialPresence: {
                accessToken: true,
                refreshToken: true,
            },
        });
        expect(JSON.stringify(module.getSnapshot())).not.toContain(account.accessToken);
        expect(JSON.stringify(module.getSnapshot())).not.toContain(account.refreshToken!);
    });

    it("correlates the wrapped login with the profile hook", async () => {
        const { api, profile } = makeApi();
        const module = new SmallUiContractsModule(api);

        await module.load();
        module.recordLogin(account);
        profile.value = { userId: account.userId, displayName: "Probe" };

        expect(module.getSnapshot().session).toMatchObject({
            source: "wrapped-login",
            userId: account.userId,
            profileUserId: account.userId,
            profileDisplayName: "Probe",
            profileCorrelated: true,
        });
    });

    it("observes profile identity for a restored session without fabricating credentials", async () => {
        const { api, profile } = makeApi();
        const module = new SmallUiContractsModule(api);
        profile.value = { userId: "@restored:example.test", displayName: "Restored" };

        await module.load();

        expect(module.getSnapshot().session).toMatchObject({
            source: "profile",
            userId: "@restored:example.test",
            profileUserId: "@restored:example.test",
            profileDisplayName: "Restored",
            profileCorrelated: undefined,
            credentialPresence: {
                accessToken: false,
                refreshToken: false,
            },
        });
    });

    it("clears wrapped login state on logout", async () => {
        const { api, profile } = makeApi();
        const module = new SmallUiContractsModule(api);

        await module.load();
        module.recordLogin(account);
        profile.value = {};

        expect(module.getSnapshot().session).toEqual({
            source: "unavailable",
            credentialPresence: {
                accessToken: false,
                refreshToken: false,
            },
        });
    });

    it("replaces stale login state when the profile switches accounts", async () => {
        const { api, profile } = makeApi();
        const module = new SmallUiContractsModule(api);

        await module.load();
        module.recordLogin(account);
        profile.value = { userId: "@other:example.test", displayName: "Other" };

        expect(module.getSnapshot().session).toEqual({
            source: "profile",
            userId: "@other:example.test",
            profileUserId: "@other:example.test",
            profileDisplayName: "Other",
            profileCorrelated: false,
            credentialPresence: {
                accessToken: false,
                refreshToken: false,
            },
        });
    });

    it("resolves rendered room context through the client API", async () => {
        const { api, getRoomCallback } = makeApi();
        const module = new SmallUiContractsModule(api);

        await module.load();
        const callback = getRoomCallback();
        expect(callback).toBeDefined();
        expect(callback!(roomId)).toBeUndefined();
        expect(api.client.getRoom).toHaveBeenCalledWith(roomId);
        expect(module.getSnapshot().room).toEqual({
            roomId,
            resolved: true,
            name: "Probe room",
            lastActiveTimestamp: 1234,
        });
    });

    it("records an unresolved room without falling back to token or DOM scraping", async () => {
        const { api, getRoomCallback } = makeApi();
        const module = new SmallUiContractsModule(api);
        vi.mocked(api.client.getRoom).mockReturnValue(null);

        await module.load();
        getRoomCallback()!(roomId);

        expect(module.getSnapshot().room).toEqual({
            roomId,
            resolved: false,
        });
    });
});
