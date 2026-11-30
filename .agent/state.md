# State

Card 1915573990034769331: strict theme schema and pure Ed25519 verification/cache core added; Electron wiring and tests pending.

Card lifecycle wiring: build-config endpoint, access-token login trigger, clear-storage logout reset, and verified-theme-only preload exposure added. NOTICE attribution added. Core typecheck passed.
Test integration: desktop Vitest 19 files, 221 passed, 2 skipped; all desktop type lint stages and focused oxlint pass. Preflight marker false positive fixed by amending NOTICE history.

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
