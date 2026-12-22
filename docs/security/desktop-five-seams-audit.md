# Desktop five security seams audit

Scope: Seventwos-owned desktop behavior and its boundary with the pinned Element Web upstream. This is a point-in-time audit, not a claim that the upstream tree has no defenses outside the paths reviewed. Citations refer to the audited revision.

## 1. IPC boundary

- `apps/desktop/src/ipc-sender.ts:8-19` accepts only `vector://` URLs on host `vector` beneath `/webapp/`.
- `apps/desktop/src/ipc-sender.ts:21-33` requires the sender to be the main-window WebContents, rejects a destroyed sender, and requires a trusted frame URL.
- `apps/desktop/src/webcontents-handler.ts:317-346` protects `userDownloadAction` with `isTrustedAppSender` before validating or consuming the download id. Note that this channel is implemented in `webcontents-handler.ts`, not `ipc.ts`.
- `apps/desktop/src/preload.cts:34-57` and `apps/desktop/src/preload.cts:85-169` expose only named preload APIs/channels; this is defense in depth rather than a substitute for main-process sender validation.
- `apps/desktop/src/webcontents-handler.ts:369-410` registers download completion and sends the opaque id to the renderer.

**Finding:** The `userDownloadAction` sender check is present; the focused regression test covers both a spoofed WebContents and an untrusted frame. No additional IPC edit is needed here.

## 2. Widget boundary

- `modules/widget-lifecycle/src/WidgetLifecycleModule.ts:36-60` parses module configuration and registers preload, identity, and capability approvers.
- `modules/widget-lifecycle/src/WidgetLifecycleModule.ts:63-90` derives approvals only from the configured permissions and intersects requested capabilities with configured patterns.
- `modules/widget-lifecycle/src/utils/matchPattern.ts:9-14` supports exact or trailing-`*` matching; a bare `*` is not an origin allowlist and therefore does not introduce a broad default allow.
- `modules/widget-lifecycle/src/config.ts:15-30` defines typed permission configuration; `modules/widget-lifecycle/src/config.ts:41-54` rejects schema-invalid configuration at parse time.

**Audit finding:** The reviewed pinned `packages/` / Matrix React SDK layer has no native Panel-3-only origin lock independent of `widget_build_url` configuration. Runtime enforcement therefore depends on the module configuration and upstream widget lifecycle behavior.

## 3. Conversation export boundary

- `modules/restricted-guests/src/RestrictedGuestsModule.ts` applies the Seventwos-owned guest restrictions and UI policy.

**Audit finding:** the reviewed upstream `packages/` export surfaces (ExportDialog, room “Export Chat”, and key-backup UI) do not expose a native runtime hook that enforces `member_conversation_export_enabled=false` together with an encrypted-room backup ACL. Do not treat the restricted-guests module as an export authorization control. Resolve this through an owned module hook or explicit upstream patch, rather than editing imported upstream files.

## 4. Bridge and over-the-air update boundary

- `apps/desktop/src/s2-infer-bridge.ts:58-74` blocks raw-base model artifacts; `apps/desktop/src/s2-infer-bridge.ts:76-124` verifies license/notice manifests, regular files, path containment, and SHA-256 integrity.
- `apps/desktop/src/s2-infer-bridge.ts:126-138` gates local requests behind the configured feature flag except for the bridge ping.
- `apps/desktop/src/local-inference-bridge.ts:17-29` constrains the protocol and compiles in pinned trust anchors/commit; empty keys fail configuration checks closed.
- `apps/desktop/src/local-inference-bridge.ts:100-123` sanitizes errors and contains paths; the verification path uses Ed25519 signatures and SHA-256 resource checks in the remainder of this file.
- `apps/desktop/src/ipc.ts:338-381` validates the renderer sender/frame and request shape before dispatching local-inference IPC.
- `apps/desktop/src/updater.ts:40-88` obtains the macOS feed URL and fetches it to check the ETag/current release before invoking the updater.

**Audit finding:** the macOS `feedUrl` fetch at `apps/desktop/src/updater.ts:42-60` has no explicit HTTPS and SSRF/private-address guard. This should be constrained to an expected configured origin before any network request.

## 5. Storage and sign-out boundary

- `apps/desktop/src/seshat-config.ts:20-38` limits Seshat tokenizer configuration to recognized modes.
- `apps/desktop/src/seshat-index.ts` manages the encrypted Seshat index lifecycle; `apps/desktop/src/seshat.ts` wires passphrase storage and `deleteEventIndex`.
- `apps/desktop/src/media-auth.ts:49-108` redirects only Matrix media paths and adds authorization only for the configured homeserver origin.
- `apps/desktop/src/data-saver-policy.cts` applies the data-saver egress policy.
- `apps/desktop/src/ipc.ts:195-201` routes `clearStorage` through `clearData`.
- `apps/desktop/src/store.ts:69-82` clears the Electron store and session storage.

**Audit finding:** `clearData` at `apps/desktop/src/store.ts:72-82` does not explicitly delete the Seshat index/passphrase entry (keytar/safeStorage) or a media cache owned outside the Electron session. No uninstall hook was identified for those artifacts. Sign-out and uninstall cleanup need a single explicit lifecycle contract.

## Outcome

The IPC guard was already implemented at the real channel owner and now has a targeted negative regression assertion. The widget, export, updater, and storage observations remain audit findings for follow-up items; no `packages/` files were changed.
