# State

Card 1915573990034769331: strict theme schema and pure Ed25519 verification/cache core added; Electron wiring and tests pending.

Card lifecycle wiring: build-config endpoint, access-token login trigger, clear-storage logout reset, and verified-theme-only preload exposure added. NOTICE attribution added. Core typecheck passed.
Test integration: desktop Vitest 19 files, 221 passed, 2 skipped; all desktop type lint stages and focused oxlint pass. Preflight marker false positive fixed by amending NOTICE history.

Windows signing gate (30 Nov 2026 UTC): tag-gated desktop releases now require signing inputs and an
Authenticode-`Valid` MSI before artifact upload; the manual artifact workflow no longer forwards signing
or notarization secrets. Release signing runs in the protected `desktop-release` environment. Focused
workflow tests pass, changed workflows pass `action-validator`, and the gate rejects the
published `v1.12.38` x64 MSI with `NotSigned`. A signing-environment certificate/import path remains an
external L2 release-owner dependency.

Reviewer fixes: session-generation/abort-safe logout with ordered cache deletion; idempotent login, unique atomic temp files, identity-safe refresh cleanup, signed-in offline fallback; trusted IPC sender checks and eager logout service creation. Schema own-key/allowlist hardening and real signature/cache/race/IPC unit coverage. Vitest 19 files: 228 passed, 2 skipped.

Review remediation: WIP prefix applied; deterministic renderer token-response themeLogin IPC, hashed per-session refresh/reset, best-effort logout, and diagnostics implemented; focused tests 32 passed.

Verification: focused 32 passed. Full pnpm vitest: 469 passed, 2 skipped, but workspace run failed from missing libatk and unresolved module-api package. Typecheck and JS/workflow lint passed; aggregate lint blocked by 31 pre-existing format files, knip by existing unused expect dependency. pr-preflight passed.

Judge remediation: read-only pre-auth theme reads, serialized user-switch cache cleanup, logout race guards, dead token hook removed, strict theme-name allowlist; focused Vitest 34 passed, desktop typecheck passed, oxlint 0 warnings/errors, pr-preflight passed.

Implementation: deterministic renderer token request retained; removed unreachable session branch; notifyThemeLogin now safely absorbs/logs service failures.

Verification: focused 38 passed. Full unit run: 473 passed, 2 skipped; aggregate failed on missing libatk for Playwright browser.

OCR lifecycle fix: renderer initialise deterministically requests a trusted access-token response; invalid and oversized session keys are rejected at IPC/service boundaries; session switches clear stale themes; dead generation branch removed; notify failure is caught. Verification: focused Vitest 35 passed; desktop typecheck PASS; changed-file oxlint PASS.

OCR blocker remediation: requestThemeLogin now performs a scoped one-shot access-token request through the shared helper, logs in only after receiving its response, and no longer competes through a permanent userAccessToken listener; preload themeLogin requires its session key. Targeted RED/GREEN complete: ipc.test.ts 16 passed.

Final OCR verification: desktop Vitest 19 files / 234 passed, 2 skipped; changed-file oxlint 0 warnings/errors; desktop src and node TypeScript checks passed; pr-preflight passed; PR #74 title set to WIP.

PR #76 handoff verification: focused desktop Vitest 23/23 passed; upstream patch policy and 69/69 policy unit tests passed; desktop all-stage typecheck, changed-file oxlint, and pr-preflight passed. Pinned web bundle production build passed with 11 patches. Electron build passed TS/resources/unpacked packaging but final deb assembly hit EDQUOT despite 40G reported free. Generated artifacts cleaned.

## F5 viz renderer

- Implemented safe com.seventwos.viz renderer for all nine chart kinds.
- Unit tests, typecheck, build, oxlint, and four Light/Dark desktop/mobile screenshots verified.

## B4 viz chart/table accessibility states

- Added roving arrow/Home/End chart focus, accessible data marks/captions, and empty/loading/error states.
- Focused Vitest 60 passed; typecheck/build/oxlint/format pass; Playwright Light/Dark desktop and 390px checks pass.

- 2026-11-30: Heatmap contrast remediation uses fixed foreground/background pairs for all intensity bands; removed duplicate title tooltip announcement. Added heatmap/pie/scatter keyboard coverage, heatmap contrast/title assertions, and custom errorMessage coverage. Focused Vitest 66 passed; typecheck/build/format/oxlint/preflight pass. Playwright attempted 7 tests but Electron could not launch on host (missing libgtk-3.so.0); Docker fallback unavailable because daemon is not running.

Follow-up verification fix (26 Nov 2026 UTC): separated PR-diff allowlist validation from unconditional HEAD tree verification so unrelated workflow/script changes do not masquerade as an import; regression now includes an unrelated README change. Verification: 47 policy tests, workflow lint, PR-scope and --verify-head upstream checks pass.

Forgejo/GitHub main reconciliation (1 Dec 2026 UTC): merged verified Forgejo `main` at
`0ad5e01e3691e48b61457bf3573fc40d9933b775` into freshly fetched GitHub `origin/main` while preserving
Azure Artifact Signing/OIDC release automation from GitHub PRs #12-#17 and Forgejo PRs #70-#78,
including the pinned web patch builder, signed themes, icon registry, theme authority, and visualization renderer.
The upstream verifier now treats removal of a formerly tracked `apps/web` tree as the established no-web
transition under `--verify-head` while still verifying the remaining imported tree, patches, and any true
import allowlist changes.

Release OIDC wiring (1 Dec 2026 UTC): run `46471708615` at main `7889f8f3` failed x64 and arm64
signing preflight because the protected `desktop-release` Azure identity secrets were referenced
inside the reusable Windows workflow but not passed by its caller. The release caller now passes
only `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, and `AZURE_SUBSCRIPTION_ID`; the called workflow declares
those optional inputs so the manual unsigned caller retains zero signing-secret access. The
workflow regression test failed before the wiring and passes after it.

Card 1920233096544781691: branch created from origin/main; added cross-spawn security override for all versions below 7.1.0; lockfile regenerated to cross-spawn 7.1.2; unrelated floating Git refresh removed; pr-preflight, frozen lockfile, JS lint, and desktop unit tests pass (242 passed, 2 skipped). Format check reports 32 pre-existing untouched files.

PR #79 OCR remediation: malformed Matrix task state and adapter failures now fall back to an empty canvas; module load creates/reuses its mount and defensively adopts only real CSSStyleSheets. Added focused startup/state tests. Verification: 5 files / 16 tests passed; canvas typecheck, build, oxlint, and changed-file format passed.
