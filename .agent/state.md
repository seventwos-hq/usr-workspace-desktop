# State (25 Nov 2026 UTC)
Card 1911275418195854934. Forgejo PR #55 `ci/desktop-release-cdn`.
Done: rebased onto origin/main and dropped merge commit; strict SemVer prerelease handling; retained collision-safe `desktop-v*` tags; main-only workflow branch targets; regression tests added.
Verification: Forgejo run 3718 pr-check failed because pnpm skipped Electron install script; Vitest workers raced to download one shared runtime. electron is now allowed in pnpm allowBuilds; desktop Vitest PASS (18 files, 212 passed, 2 skipped; no lazy download). upstream_verify PASS; pr-preflight PASS.
Next: push PR #55 head and await rerun.
Planka helper unavailable on devserver.

Review fix (26 Nov 2026 UTC): addressed OCR blocking findings by fail-closing reusable build base selection, validating tag reachability, passing event values via env, and adding unconditional HEAD upstream-tree verification with regression coverage. Tests: 82 upstream policy passed; desktop 18 files, 212 passed, 2 skipped; workflow lint pass; upstream_verify PR-scope pass; pr-preflight pass.

Follow-up (26 Nov 2026 UTC): explicitly fetch non-local PR/merge-group base SHAs before upstream verification; added a regression contract test for fail-closed base selection, HEAD verification, and SHA fetch. Verification: 47 upstream/workflow policy tests pass; workflow lint pass; upstream_verify PR-scope pass.

Follow-up verification fix (26 Nov 2026 UTC): separated PR-diff allowlist validation from unconditional HEAD tree verification so unrelated workflow/script changes do not masquerade as an import; regression now includes an unrelated README change. Verification: 47 policy tests, workflow lint, PR-scope and --verify-head upstream checks pass.

Card 1917816036212606634 (29 Nov 2026 UTC): isolated worktree card/1917816036212606634-desktop-debt-wins from origin/main. Scope: add lockfile-keyed pnpm store cache to Forgejo pr-check; preserve existing install retry policy.

Verification (29 Nov 2026 UTC): cache contract RED then GREEN; lint:js PASS (0 warnings/errors); workspace lint:types PASS; desktop Vitest 18 files, 212 passed, 2 skipped. Full pnpm lint blocked on 35 pre-existing format issues; changed implementation remains surgical. Next: preflight, push, Draft PR.

Push gate follow-up: reproduced long-base64 false positive on generated card branch. Added a narrow card/<digits>- prefix normalization in disclosure checker with regressions for card and non-card branches. Focused suite 3 passed; exact branch checker 0 hits.

CI repair (29 Nov 2026 UTC): PR #70 root causes were Forgejo rejecting an unquoted hashFiles lockfile expression and the trusted base checker flagging the generated card numeric prefix. Added runner-compatible quoting and normalized only the card prefix in disclosure.yml before passing the branch to the unchanged base checker. RED/GREEN: 2 failures then 4 focused tests passed; exact base-checker repro passes with normalized branch. Commit 7e363146cd.

Verification closeout (29 Nov 2026 UTC): focused pytest 4 passed; pnpm lint:js passed (0 warnings/errors); sequential workspace lint:types passed; devq desktop Vitest with --maxWorkers=2 passed 18 files, 212 tests passed, 2 skipped; pr-preflight passed merge_clean=True. Push-ready commits 7e363146cd and af4827c234.

Forgejo quote follow-up (29 Nov 2026 UTC): rerun 3910 parsed double-quoted hashFiles expression but Forgejo expressions only accept single-quoted strings. Changed to hashFiles('pnpm-lock.yaml') and matching contract; focused 4/4 passed. Commit c4098eac39.

PR #70 delegated verification (29 Nov 2026 UTC): exact pushed head 24d1ae9dc5 returns success for disclosure, alibaba-ocr-disclosure, pr-check, semgrep, security, and upstream-verify. OCR code review remains pending solely because the PR title is WIP. Focused pytest 4/4, lint:js, sequential workspace lint:types, and pr-preflight pass; direct Vitest is gated by devq and queued behind cargo work.

PR #70 rebase/recheck (29 Nov 2026 UTC): rebased ca7537639c onto current origin/main with no replay or conflicts. Verified merge-base HEAD==origin/main and merge-tree clean. Forgejo pr-check failure cause was invalid hashFiles expression quoting; fix is retained as hashFiles single-quoted syntax. Focused pytest 4/4, workflow lint PASS, bounded devq Vitest 18 files/212 passed/2 skipped. A scoped pnpm lint:js invocation was non-actionable because oxlint ignores Python/YAML paths (0 files).

Judge fix WIP: verify_head enforces import policy, pin tag, HEAD tree, and patches.

Judge follow-up: restored unconditional verify-head tree/patch checks with drift regression; absent apps/web now enforces import allowlist and pinned tag. Verification: 95 upstream policy tests PASS; both upstream_verify modes PASS; pr-preflight PASS (merge_clean=True).

Split follow-up checkpoint (29 Nov 2026 UTC): main-based docs/scripts branch isolates the excluded scope from PR #71. upstream_verify PASS (no import); pytest 98 passed, 43 subtests, 1 failed because test_repository_does_not_track_apps_web depends on PR #71 removing apps/web. Keep local until PR #71 merges, then rebase and run full gates.


PR #71 follow-up rebase (29 Nov 2026 UTC): #71 squash-merged as 0f26dd12da; removed its worktree/local branch. Rebased chore/patch-build-documentation cleanly onto updated origin/main at a18bc18332. Running unit tests, upstream_verify, and pr-preflight before Draft WIP PR.

Judge PR #73 follow-up (29 Nov 2026 UTC): converted build patch-path contracts to unittest.TestCase discovery and retained feedback slot as an index assertion; focused 4/4 PASS.

Restored import-plus-patches verifier regression coverage; focused contract PASS.

Hardened isolated archive extraction: reject invalid roots/member paths, require directory root, safely validate pre-3.12 fallback, and use sys.executable. Focused extraction tests PASS.

Updated upstream intake documentation to reference scripts/upstream/build_webapp.py.

Final verification: unittest 101 PASS (including 6 discovered build patch-path contracts); upstream_verify --base origin/main --head HEAD --verify-head PASS; pr-preflight PASS, merge_clean=True.
