## Packaging builds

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
`Publish Seventwos Desktop Release` workflow is tag-gated; Windows release builds require protected signing inputs
and an Authenticode-`Valid` MSI before artifact upload or publication. Certificate material is owned by the signing
environment and is never stored in this repository. macOS notarisation and Linux package signing remain separate
future work.
