## Packaging builds

### Versioning
Seventwos Desktop uses Seventwos SemVer, starting at `0.1.0` and reaching `1.0.0` at GA.
Stable releases use `desktop-vX.Y.Z` tags; beta releases use `desktop-vX.Y.Z-beta.N`.
This version is decoupled from upstream Element versions and keeps Windows MSI `ProductVersion` within its numeric bounds.

Seventwos Workspace for Desktop artifacts are built by the
[`build_desktop_and_deploy.yaml`](https://github.com/seventwos-hq/usr-workspace-desktop/blob/main/.github/workflows/build_desktop_and_deploy.yaml)
GitHub Actions workflow.

This workflow is triggered manually (`workflow_dispatch`) rather than on a schedule. It builds repository-owned
web patches and produces unsigned macOS, Windows, and Linux artifacts as selected via the workflow's inputs.

### Triggering a manual build

Go to the
[`build_desktop_and_deploy.yaml`](https://github.com/seventwos-hq/usr-workspace-desktop/actions/workflows/build_desktop_and_deploy.yaml)
workflow page in this repository:

1. Click `Run workflow`
1. Select the desired variant and platform inputs
1. Click the green `Run workflow`

### Signing and distribution

The manual workflow produces unsigned artifacts only and does not publish them. The separate
`Publish Seventwos Desktop Release` workflow is tag-gated. Its Windows jobs use the protected `desktop-release`
environment, receive `id-token: write`, exchange GitHub OIDC with `azure/login`, and sign with Azure Artifact Signing
account `s2-artifact-signing` / certificate profile `s2-desktop-public-v1`. OIDC is limited to those release jobs;
manual artifact builds receive no signing secrets and no `id-token` permission.

The signing configuration uses `https://jpe.codesigning.azure.net/` and publisher `Seventwos Pte Ltd`, with SHA256
file and timestamp digests and the Microsoft RFC3161 timestamp service. Every release MSI and unpacked Windows
executable is checked for a valid, timestamped Authenticode signature, the exact publisher CN, and the expected
Microsoft Identity Verification / Trusted Signing chain before upload or publication. Certificate material is issued
for three days by Azure and remains validated by the timestamp; no certificate or private key is stored in the
repository.

The explicit `signing-mode: legacy` subject-and-thumbprint configuration remains available to protected private build
environments.
macOS notarisation and Linux package signing remain separate future work.
