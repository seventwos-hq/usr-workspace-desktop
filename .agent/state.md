# State
Last updated: 2026-12-07

## Current card

AGPL-safe desktop release compliance. This workstream owns corresponding-source
generation and validation, release integrity manifests, notices, and tag-gated
release checks. Al owns product-visible branding, `.seventwos/**`, and
`apps/desktop/seventwos.org/**`.

## Acceptance

- Generate `source.tar.gz` from the exact tagged repository tree.
- Close the source inventory with the approved Element Web source and native
  `matrix-seshat` source, plus lockfiles, patches, scripts, notices, and build
  instructions.
- Bind the tagged commit, version, web bundle, source archive, checks, and
  installer artifacts in one deterministic integrity manifest.
- Fail closed on mismatched versions or hashes, incomplete notices/source
  coverage, unsafe paths, secrets, or inconsistent platform installer metadata.
- Keep production signing, publication, merge, tagging, and CDN changes outside
  this implementation and require separate authorization.

## Evidence

- Branch: `tcp-a-agpl-release-compliance`.
- Independent purpose review: changes required; PUR-001 through PUR-005.
- Integrated Al commit `ef254c3ed7f9422258cb261cc181ac9628acbed9` and its
  required full product/policy parent tree. The PR preserves that commit in
  ancestry and 179/180 Al-owned blobs remain byte-exact; the sole delta is the
  live-main update to `apps/desktop/scripts/prepare-web-bundle.test.ts`. The
  superseded `seventwos.org` config tree was removed.
- The shared Electron packaging config differs from Al's blob only by TCP's
  AGPL notice/resource entries.
- Al's `.seventwos` state records complete v1.12.35 candidate evidence but
  remains `pending-release-approval`; release-tag generation correctly fails
  closed until that approval selects the bundle.
- The existing trusted upstream policy validator already verifies bundle
  signatures, commit/tag provenance, evidence, and append-only ledger data.
- OUT-002 is fixed by independently regenerating and byte-comparing
  `repository.tar` from the checked-out commit, with a tampered-tree test.
- OUT-003 is fixed by pinned, SHA-256-verified Gitleaks 8.30.1 over an exact
  Git-tree export, with only reviewed line-exact public values and the MAS
  static-key test-fixture path allowlisted, plus a sealed exact-commit report;
  malformed, non-empty, wrong-commit, wrong-binary, or wrong-policy reports
  fail. The scanner itself reports zero leaks on the exact integrated tree.
- Twelve focused compliance tests pass on the combined tree.
- Linux exact-tree export: 31/31 upstream policy and release compliance tests
  pass. Focused Al branding/package suite: 119 pass and 2 platform skips; one
  Windows temp-directory cleanup `EPERM` passed on isolated retry. All five
  desktop type-check targets and seven affected workflow validators pass.
- On Windows, the broad desktop suite has 306 passing, 2 skipped, and three
  unrelated/platform-sensitive failures: a pre-existing path separator
  assertion, an Al IPC mock reset assumption, and a 5-second module-load
  timeout. Focused Al and compliance suites are run separately for release
  evidence.
- Planka evidence comment: `1924900777403352265`; the card status is unchanged.
- Live `main` rule `25233290` requires a pull request and Copilot review.
  Exactly one protected PR is open: `#33`.

## Next

- OUT-002/003 are implemented and evidenced; the bounded review ceiling
  prevents a third autonomous review loop and residual closure should be
  verified by the normal protected-PR reviewer.
- Consume the automatic latest-head Copilot review and close directly coupled
  blockers only, within the existing bounded review ceiling.
- Obtain licensing/compliance acceptance, production signing evidence, and
  authorised CDN publication before production release.
