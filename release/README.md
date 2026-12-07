# Release compliance

This directory defines the Seventwos Desktop release-integrity contract. The
product selection and branding inputs in `.seventwos/**` and
`apps/desktop/seventwos.com/**` are owned by the product workstream. Release
compliance consumes an approved selection; it does not reconstruct or edit it.

## Release inputs

An `vX.Y.Z` tag is the only stable release input. The tag must identify the
checkout exactly, match `apps/desktop/package.json`, and match the version in
`SOURCE_OFFER.md` and every packaged application. A stable tag run has no
version, variant, bundle URL, digest, or source URL override.

The upstream policy validator verifies the selected Element Web bundle's
detached signature, trusted signing key, tag and commit, SHA-256 digest, human
approval, and required product evidence. The release validator additionally
rejects mismatches and missing source/notices.

## Corresponding source

`scripts/release/compliance.py archive` creates `source.tar.gz` from:

1. `git archive` of the exact tagged Desktop commit, including lockfiles,
   patches, build scripts, workflow configuration, notices, and build inputs.
2. `git archive` of the exact approved Element Web commit that produced the
   pinned web bundle.
3. The exact pinned `matrix-seshat` npm source package, verified by SHA-512.
4. A generated manifest binding commits, URLs, hashes, signatures, notices, and
   native source identity, plus the clean report from the pinned Gitleaks
   scanner.

Archive entries use sorted paths, zeroed ownership/timestamps, and a gzip header
with no timestamp or filename. The tag job generates the archive twice and
requires byte-for-byte equality.

Before compliance generation, `scripts/release/scan-secrets.sh` exports the
exact checked-out Git tree, verifies a pinned Gitleaks 8.30.1 Linux binary by
SHA-256, and runs all maintained default rules with `.gitleaks.toml`. The
allowlist contains only reviewed public/read-only key or hash lines and the
dedicated MAS test-container path with static local signing keys. Future
exceptions must be line-exact or narrowly path-scoped and independently
reviewed. The validator fails on any non-empty, malformed, missing, wrong-
commit, wrong-binary, or wrong-config report and binds the clean report,
scanner version, configuration hash, and commit into the release manifests.

To inspect a release, download and verify `SHA256SUMS`, extract `source.tar.gz`,
and read `generation-manifest.json`. The nested `repository.tar` is the tagged
Desktop tree. Use the Node version declared by the repository and install with
the pinned package manager and `pnpm install --frozen-lockfile`. The Element Web
and `matrix-seshat` source trees retain their own build and package-manager
lockfiles. `apps/desktop/README.md` describes the Desktop fetch and package
steps.

The archive intentionally relies on documented general-purpose build tools and
operating-system system libraries. A release cannot be approved until the
designated licensing/compliance reviewer accepts the component inventory,
external dependencies, notices, and any system-library classification. That
legal acceptance is evidence, not something the generator can infer.

## Integrity and authentication

Each platform build verifies the packaged licence, notices, source-offer URL,
and application version. It emits a platform record for its exact installer
hashes. The final `release-manifest.json` binds all five required
Windows/macOS/Linux records, installer hashes, the approved web bundle and
signature evidence, the exact Desktop commit, and `source.tar.gz`.

This manifest is an **unsigned integrity record**. It does not claim that the
producer or approver authenticated the release. Production signing is a separate
mandatory control and must authenticate the final immutable bytes. Do not sign
afterward without regenerating and rechecking the release manifest.

## Publication contract

The source offer for Desktop version `X.Y.Z` is:

`https://downloads.seventwos.com/vX.Y.Z/source.tar.gz`

Its version directory must also contain `release-manifest.json` and
`SHA256SUMS` plus every installer named by the manifest. The version path must
be immutable and retained for the supported AGPL source-offer period. The
object-code download page and installed notices must point to the same version.

An authorised release operator must:

1. Upload the source archive, manifest, checksums, and exact signed installers
   as one versioned publication unit.
2. Verify every published byte against the manifest and `SHA256SUMS`.
3. Verify that the source URL, manifest URL, and installer URLs resolve without
   redirecting to a moving release.
4. Publish the source and offer directions at the same time as, or before, the
   object code.
5. Preserve the publication and signature evidence with the release approval.

The current repository job stops after producing a CI artifact because no
authorised Seventwos CDN deployment credential or publication API is present.
Production release approval therefore remains blocked until an environment-
protected, separately reviewed publication step satisfies this contract.
After an authorised publication, run `Verify Desktop Release Publication` from
the same immutable tag. It refuses redirects, verifies every URL from that tag's
version directory, and hashes the source and installer bytes against the
manifest and `SHA256SUMS`.
