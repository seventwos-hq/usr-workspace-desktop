# Seventwos Workspace for Desktop

Desktop client for Seventwos Workspace, built on a pinned fork of [`element-hq/element-web`](https://github.com/element-hq/element-web) (`v1.12.35`) over [Matrix](https://matrix.org/).

Sibling clients: [iOS](https://github.com/seventwos-hq/usr-workspace-ios) · [Android](https://github.com/seventwos-hq/usr-workspace-android) · [Releases](https://github.com/seventwos-hq/usr-workspace-desktop/releases)

## Scope

This repository contains only the desktop client interface, packaging, local encrypted storage, and generic device integrations.

## Where to edit

| Path | Rule |
|---|---|
| `modules/`, `apps/desktop/seventwos.com/` | Seventwos layer - make product and branding changes here. |
| `apps/desktop/` | Desktop shell - keep changes minimal. |
| `packages/` | Upstream import - do not edit in place. |

## Build

Requires Node `>=22.18` and `pnpm`.

```bash
pnpm install
pnpm --dir apps/desktop start
pnpm --dir apps/desktop build
CI=true NX_DAEMON=false pnpm lint
CI=true NX_DAEMON=false pnpm test:unit
```

## License & provenance

Modified from upstream [`element-hq/element-web`](https://github.com/element-hq/element-web) (`v1.12.35`). Inherited notices:
- Copyright (c) 2014 - 2017 OpenMarket Ltd.
- Copyright (c) 2017 Vector Creations Ltd.
- Copyright (c) 2017 - 2025 New Vector Ltd.

Repository-owned code and modifications are licensed under **GNU AGPL-3.0-only** ([`LICENSE-AGPL-3.0`](LICENSE-AGPL-3.0)). Corresponding source: [`SOURCE_OFFER.md`](SOURCE_OFFER.md). Attributions and third-party terms: [`NOTICE`](NOTICE) · [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
