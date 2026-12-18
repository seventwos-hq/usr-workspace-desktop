import subprocess
import tempfile
import textwrap
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / ".github/workflows/desktop-validation.yaml"
PR_CHECK_WORKFLOW = ROOT / ".forgejo/workflows/pr-check.yml"
PREPARE_WORKFLOW = ROOT / ".github/workflows/build_desktop_prepare.yaml"
RELEASE_WORKFLOW = ROOT / ".github/workflows/seventwos-desktop-release.yml"
MANUAL_WORKFLOW = ROOT / ".github/workflows/build_desktop_and_deploy.yaml"


class DesktopValidationWorkflowTests(unittest.TestCase):
    def test_tracked_files_do_not_publish_azure_qa_hostnames(self) -> None:
        tracked = subprocess.check_output(
            ["git", "ls-files", "-z"], cwd=ROOT, text=True
        ).split("\0")
        azure_host_suffix = ".cloudapp" + ".azure.com"
        published_hostnames = []
        for relative_path in filter(None, tracked):
            path = ROOT / relative_path
            try:
                contents = path.read_text(encoding="utf-8")
            except (UnicodeDecodeError, OSError):
                continue
            if azure_host_suffix in contents:
                published_hostnames.append(relative_path)
        self.assertEqual(published_hostnames, [])

    def test_resolved_electron_is_installed_before_parallel_unit_tests(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        install = workflow.index(
            "run: pnpm install --frozen-lockfile --filter seventwos-workspace-desktop"
        )
        prepare = workflow.index(
            "run: pnpm --filter seventwos-workspace-desktop exec install-electron"
        )
        tests = workflow.index(
            "run: pnpm --filter seventwos-workspace-desktop test:unit --run"
        )
        self.assertLess(install, prepare)
        self.assertLess(prepare, tests)
        step = workflow[:prepare].rsplit("            - name:", 1)[1]
        self.assertNotIn("if:", step)
        self.assertNotIn("continue-on-error:", step)
        self.assertNotIn("--maxWorkers", workflow)
        self.assertNotIn("--no-file-parallelism", workflow)

    def test_small_ui_contract_probe_is_validated_live(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        self.assertIn(
            "--filter @seventwos/workspace-module-small-ui-contracts",
            workflow,
        )
        self.assertIn(
            "--filter @element-hq/element-web-playwright-common",
            workflow,
        )
        for command in [
            "pnpm --filter @seventwos/workspace-module-small-ui-contracts build",
            "pnpm --filter @seventwos/workspace-module-small-ui-contracts lint:types",
            "pnpm --filter @seventwos/workspace-module-small-ui-contracts test:unit",
        ]:
            self.assertIn(command, workflow)

        prerequisite = workflow.split(
            "            - name: Verify Small UI Playwright prerequisites", 1
        )[1].split("\n            - name:", 1)[0]
        self.assertIn("command -v docker", prerequisite)
        self.assertIn("docker info >/dev/null", prerequisite)
        self.assertNotIn("if:", prerequisite)
        self.assertNotIn("continue-on-error:", prerequisite)

        chromium = workflow.split(
            "            - name: Install Small UI Playwright Chromium", 1
        )[1].split("\n            - name:", 1)[0]
        self.assertIn("timeout-minutes: 10", chromium)
        self.assertIn("pnpm exec playwright install --with-deps chromium", chromium)

        live = workflow.split(
            "            - name: Run live Small UI Playwright probe", 1
        )[1].split("\n            - name:", 1)[0]
        self.assertIn("timeout-minutes: 15", live)
        self.assertIn(
            "pnpm exec playwright test --config modules/playwright.config.ts",
            live,
        )
        self.assertIn(
            "pnpm exec nx run @element-hq/element-web-playwright-common:build:playwright",
            live,
        )
        self.assertIn(
            "--project=@seventwos/workspace-module-small-ui-contracts",
            live,
        )
        self.assertNotIn("if:", live)
        self.assertNotIn("continue-on-error:", live)


    def test_validation_runs_on_main_pull_requests(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        pull_request = workflow.split("    pull_request:", 1)[1].split("    merge_group:", 1)[0]
        self.assertIn("- main", pull_request)
        self.assertNotIn("- develop", pull_request)

    def test_workflow_yaml_is_linted_in_validation(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        self.assertIn("pnpm lint:workflows", workflow)
        self.assertNotIn("action-validator --no", workflow)

    def test_pnpm_cache_key_is_lockfile_stable(self) -> None:
        workflow = PR_CHECK_WORKFLOW.read_text(encoding="utf-8")
        cache = workflow.split("      - uses: actions/cache@v4", 1)[1].split(
            "      - name: Report pnpm cache status", 1
        )[0]
        self.assertIn("path: /tmp/pnpm-store", cache)
        self.assertIn("key: pnpm-${{ runner.os }}-${{ hashFiles('pnpm-lock.yaml') }}", cache)
        self.assertIn("restore-keys: pnpm-${{ runner.os }}-", cache)
        self.assertEqual(cache.count("hashFiles('pnpm-lock.yaml')"), 1)

    def test_validation_trigger_scopes_are_explicit(self) -> None:
        triggers = WORKFLOW.read_text(encoding="utf-8").split("\non:\n", 1)[1].split(
            "\nconcurrency:", 1
        )[0]
        self.assertIn('    push:\n        branches:\n            - "release/**"', triggers)
        self.assertIn("    pull_request:\n        branches:\n            - main", triggers)
        self.assertIn("    merge_group:\n        types:\n            - checks_requested", triggers)
        self.assertEqual(triggers.count("    merge_group:"), 1)

    def test_prepare_fails_closed_and_verifies_the_head_tree(self) -> None:
        workflow = PREPARE_WORKFLOW.read_text(encoding="utf-8")
        validate = workflow.index("            - name: Validate inputs")
        install = workflow.index("            - name: Install build dependencies")
        step = workflow[validate:install]
        self.assertIn("PR_BASE_SHA: ${{ github.event.pull_request.base.sha }}", step)
        self.assertIn("MERGE_GROUP_BASE_SHA: ${{ github.event.merge_group.base_sha }}", step)
        run = step.split("run: |", 1)[1]
        self.assertNotIn("${{ github.base_ref }}", run)
        self.assertNotIn("${{ github.ref_type }}", run)
        self.assertIn("BASE=\"$PR_BASE_SHA\"", step)
        self.assertIn("BASE=\"$MERGE_GROUP_BASE_SHA\"", step)
        self.assertIn("git merge-base --is-ancestor HEAD origin/main", step)
        self.assertNotIn("git merge-base --is-ancestor origin/main HEAD", step)
        self.assertIn("git fetch --no-tags origin \"$BASE\"", step)
        self.assertIn("git rev-parse --verify \"${BASE}^{commit}\"", step)
        self.assertIn("upstream_verify.py --base \"$BASE\" --head HEAD --verify-head", step)
        self.assertIn("cannot determine trusted upstream base", step)

    def test_prepare_builds_repository_owned_web_patches(self) -> None:
        workflow = PREPARE_WORKFLOW.read_text(encoding="utf-8")
        self.assertIn("python3 scripts/upstream/build_webapp.py", workflow)
        builder = (ROOT / "scripts/upstream/build_webapp.py").read_text(encoding="utf-8")
        self.assertIn("apply_patches.py", builder)
        self.assertIn("pnpm", builder)
        self.assertIn("webapp.asar", builder)
        self.assertIn("webapp.provenance.json", builder)
        self.assertNotIn("web-bundle-url", workflow)
        self.assertNotIn("web-bundle.tar.gz", workflow)

    def test_windows_arm64_openssl_installs_perl_template_module(self) -> None:
        workflow = (ROOT / ".github/workflows/build_desktop_windows.yaml").read_text(encoding="utf-8")
        step = workflow[workflow.index("            - name: Install Perl Text::Template for OpenSSL"):workflow.index("            - name: Choco install NetWide Assembler")]
        self.assertIn("strawberryperl", step)
        self.assertIn("Text::Template", step)
        self.assertIn("PERL=$perl", step)
        check = step.index("& $perl -MText::Template -e 1", step.index("if ($LASTEXITCODE -ne 0)"))
        failure = step.index("if ($LASTEXITCODE -ne 0)", check)
        output = step.index("Out-File -FilePath $env:GITHUB_PATH", failure)
        self.assertLess(check, failure)
        self.assertLess(failure, output)
        self.assertIn("apps\\desktop\\scripts\\cl.bat", workflow)
        self.assertIn("inputs.arch == 'arm64'", step)

    def test_linux_hak_build_uses_compatibility_container(self) -> None:
        workflow = (ROOT / ".github/workflows/build_desktop_linux.yaml").read_text(encoding="utf-8")
        natives = workflow[workflow.index("            - name: Build Natives"):workflow.index("            - name: Fix permissions")]
        self.assertIn("docker build", natives)
        self.assertIn("docker run --rm", natives)
        self.assertIn("ARCH: ${{ inputs.arch }}", natives)
        self.assertIn("linux/$ARCH", natives)
        self.assertNotIn("linux/${{ inputs.arch }}", natives)
        self.assertIn("pnpm run build:native", natives)
        self.assertNotIn("docker/build-push-action", natives)
        self.assertNotIn("rustup toolchain install", natives)

    def test_linux_native_container_restores_workspace_ownership(self) -> None:
        workflow = (ROOT / ".github/workflows/build_desktop_linux.yaml").read_text(encoding="utf-8")
        container = workflow.index("docker run --rm")
        permissions = workflow.index("            - name: Fix permissions")
        native_libs = workflow.index("            - name: Check native libraries in hak dependencies")
        build_app = workflow.index("            - name: Build App")
        step = workflow[permissions:native_libs]
        self.assertLess(container, permissions)
        self.assertLess(permissions, build_app)
        self.assertIn('workspace_root="$(realpath -e -- "$GITHUB_WORKSPACE")"', step)
        self.assertIn('runner_work_root="$(realpath -e -- /home/runner/work)"', step)
        self.assertIn('case "$workspace_root/" in', step)
        self.assertIn('"$runner_work_root/"*) ;;', step)
        self.assertIn('"$(id -u):$(id -g)" -- "$workspace_root"', step)
        self.assertIn('u+rwX -- "$workspace_root"', step)
        self.assertNotIn('"$GITHUB_WORKSPACE"', step.replace('realpath -e -- "$GITHUB_WORKSPACE"', ""))
        self.assertNotIn("apps/desktop/.hak", step)
        self.assertNotIn("**/node_modules", step)

    def test_linux_caches_are_ref_scoped_without_restore_keys(self) -> None:
        workflow = (ROOT / ".github/workflows/build_desktop_linux.yaml").read_text(encoding="utf-8")
        hak_cache = workflow.split("            - name: Cache .hak", 1)[1].split(
            "            - uses: pnpm/action-setup", 1
        )[0]
        self.assertIn(
            "key: ${{ runner.os }}-${{ github.ref }}-${{ inputs.sqlcipher }}-${{ inputs.arch }}-${{ hashFiles('apps/desktop/hakHash', 'apps/desktop/electronVersion', 'apps/desktop/dockerbuild/*') }}",
            hak_cache,
        )
        self.assertNotIn("restore-keys:", hak_cache)

        whisper_cache = workflow.split("            - name: Cache whisper.cpp binary", 1)[1].split(
            "            - name: Fetch whisper.cpp binary", 1
        )[0]
        self.assertIn(
            "key: whisper-${{ runner.os }}-${{ github.ref }}-${{ inputs.arch }}-${{ hashFiles('apps/desktop/scripts/fetch-whisper.ts') }}",
            whisper_cache,
        )
        self.assertNotIn("restore-keys:", whisper_cache)

    def test_windows_and_macos_whisper_caches_are_ref_scoped(self) -> None:
        win_workflow = (ROOT / ".github/workflows/build_desktop_windows.yaml").read_text(encoding="utf-8")
        win_cache = win_workflow.split("            - name: Cache whisper.cpp binary", 1)[1].split(
            "            - name: Fetch whisper.cpp binary", 1
        )[0]
        self.assertIn(
            "key: whisper-${{ runner.os }}-${{ github.ref }}-${{ inputs.arch }}-${{ hashFiles('apps/desktop/scripts/fetch-whisper.ts') }}",
            win_cache,
        )
        self.assertNotIn("restore-keys:", win_cache)

        mac_workflow = (ROOT / ".github/workflows/build_desktop_macos.yaml").read_text(encoding="utf-8")
        mac_cache = mac_workflow.split("            - name: Cache whisper.cpp binary", 1)[1].split(
            "            - name: Fetch whisper.cpp binary", 1
        )[0]
        self.assertIn(
            "key: whisper-${{ runner.os }}-${{ github.ref }}-darwin-universal-${{ hashFiles('apps/desktop/scripts/fetch-whisper.ts') }}",
            mac_cache,
        )
        self.assertNotIn("restore-keys:", mac_cache)

    def test_release_upload_drains_all_pids_before_exiting(self) -> None:
        workflow = RELEASE_WORKFLOW.read_text(encoding="utf-8")
        upload_step = workflow.split("            - name: Upload versioned installers", 1)[1].split(
            "            - name: Publish versioned download manifest", 1
        )[0]
        self.assertIn("rc=0", upload_step)
        self.assertIn('wait "$pid" || rc=$?', upload_step)
        self.assertIn('exit "$rc"', upload_step)

    def test_release_stages_and_manifests_every_supported_platform(self) -> None:
        workflow = RELEASE_WORKFLOW.read_text(encoding="utf-8")
        expected = {
            "win-x64.msi": "artifacts/release-win-x64",
            "win-arm64.msi": "artifacts/release-win-arm64",
            "macos.dmg": "artifacts/release-macos",
            "linux-amd64.deb": "artifacts/release-linux-amd64-sqlcipher-static",
            "linux-arm64.deb": "artifacts/release-linux-arm64-sqlcipher-static",
        }
        stage = workflow[workflow.index("            - name: Validate release tag, branch policy, and stage installers"):workflow.index("            - name: Build and sign channel manifest")]
        manifest = workflow[workflow.index("            - name: Build and sign channel manifest"):workflow.index("            - name: Upload versioned installers")]
        for filename, artifact in expected.items():
            self.assertIn(artifact, stage)
            self.assertIn(filename, stage)
        self.assertIn("scripts/release/manifest.py generate", manifest)
        self.assertIn("trap 'rm -f manifest-key.pem' EXIT", manifest)
        uploads = workflow[workflow.index("            - name: Upload versioned installers"):]
        self.assertLess(
            uploads.index("            - name: Publish current channel manifest"),
            uploads.index("            - name: Remove release signing material"),
        )
        self.assertIn("rm -f manifest-key.pem manifest.json", uploads)
        self.assertEqual(workflow.count("fail-fast: false"), 2)

    def test_release_requires_valid_windows_signatures_before_upload(self) -> None:
        workflow = (ROOT / ".github/workflows/build_desktop_windows.yaml").read_text(encoding="utf-8")
        release = RELEASE_WORKFLOW.read_text(encoding="utf-8")
        self.assertNotIn("secrets: inherit", workflow)
        self.assertNotIn("secrets: inherit", release)
        signing = workflow[workflow.index("            require-signing:"):workflow.index("        secrets:")]
        self.assertIn("type: boolean", signing)
        self.assertIn("default: false", signing)
        self.assertIn("signing-mode:", workflow)
        self.assertIn('default: "azure"', workflow)
        self.assertIn("signing-environment:", workflow)
        self.assertIn("environment: ${{ inputs.signing-environment }}", workflow)
        release_windows = release[release.index("    windows:"):release.index("    macos:")]
        self.assertIn(
            "require-signing: ${{ startsWith(github.ref, 'refs/tags/desktop-v') }}",
            release_windows,
        )
        self.assertIn("signing-mode: azure", release_windows)
        self.assertIn(
            "signing-environment: ${{ startsWith(github.ref, 'refs/tags/desktop-v') && 'desktop-release' || '' }}",
            release_windows,
        )
        self.assertIn("contents: read", release_windows)
        self.assertIn("id-token: write", release_windows)
        workflow_call = workflow[:workflow.index("jobs:")]
        release_secrets = release_windows.split("        secrets:\n", 1)[1].split("        with:", 1)[0]
        release_secret_names = {
            line.strip().split(":", 1)[0] for line in release_secrets.splitlines() if line.strip()
        }
        azure_secrets = {"AZURE_CLIENT_ID", "AZURE_TENANT_ID", "AZURE_SUBSCRIPTION_ID"}
        self.assertEqual(release_secret_names, azure_secrets)
        for secret in azure_secrets:
            self.assertIn(f"            {secret}: ${{{{ secrets.{secret} }}}}", release_windows)
            self.assertIn(
                f"            {secret}:\n                required: false",
                workflow_call,
            )
        self.assertNotIn("secrets: inherit", release_windows)

        credentials = workflow[
            workflow.index("            - name: Require release signing credentials"):workflow.index(
                "            - name: Cache .hak"
            )
        ]
        self.assertIn("if: inputs.require-signing", credentials)
        self.assertIn("SIGNING_MODE: ${{ inputs.signing-mode }}", credentials)
        self.assertIn("SEVENTWOS_WORKSPACE_SIGNTOOL_SUBJECT_NAME", credentials)
        self.assertIn("SEVENTWOS_WORKSPACE_SIGNTOOL_THUMBPRINT", credentials)
        self.assertIn("IsNullOrWhiteSpace", credentials)
        self.assertIn('-notin @("azure", "legacy")', credentials)
        self.assertIn("mode=legacy", credentials)
        self.assertIn("mode=azure", credentials)
        self.assertIn('"Seventwos Pte Ltd"', credentials)
        for required_input in (
            "AZURE_SIGNING_ENDPOINT",
            "AZURE_SIGNING_ACCOUNT",
            "AZURE_SIGNING_PROFILE",
            "AZURE_SIGNING_PUBLISHER_NAME",
            "AZURE_CLIENT_ID",
            "AZURE_TENANT_ID",
            "AZURE_SUBSCRIPTION_ID",
        ):
            self.assertIn(required_input, credentials)
        for secret in ("AZURE_CLIENT_ID", "AZURE_TENANT_ID", "AZURE_SUBSCRIPTION_ID"):
            self.assertIn(f"{secret}: ${{{{ secrets.{secret} }}}}", credentials)
            self.assertNotIn(f"{secret}: ${{{{ vars.{secret} }}}}", credentials)

        login = workflow.index("            - name: Sign in to Azure for Artifact Signing")
        build_app = workflow.index("            - name: Build App")
        azure_login = workflow[login:build_app]
        self.assertLess(workflow.index("            - name: Build Natives"), login)
        self.assertLess(login, build_app)
        self.assertIn("azure/login@a641126d1b8aa4d1fa005f4f92df94a3a4c4c906 # v3.1.0", azure_login)
        self.assertIn("steps.signing.outputs.mode == 'azure'", azure_login)
        for input_name, secret in (
            ("client-id", "AZURE_CLIENT_ID"),
            ("tenant-id", "AZURE_TENANT_ID"),
            ("subscription-id", "AZURE_SUBSCRIPTION_ID"),
        ):
            self.assertIn(f"{input_name}: ${{{{ secrets.{secret} }}}}", azure_login)
            self.assertNotIn(f"{input_name}: ${{{{ vars.{secret} }}}}", azure_login)

        build = workflow[
            workflow.index("            - name: Build App"):workflow.index(
                "            - name: Assert executable is present"
            )
        ]
        self.assertIn("AZURE_SIGNING_ENDPOINT: ${{ steps.signing.outputs.mode == 'azure'", build)
        self.assertIn("AZURE_SIGNING_ACCOUNT: ${{ steps.signing.outputs.mode == 'azure'", build)
        self.assertIn("AZURE_SIGNING_PROFILE: ${{ steps.signing.outputs.mode == 'azure'", build)
        self.assertIn("AZURE_SIGNING_PUBLISHER_NAME: ${{ steps.signing.outputs.mode == 'azure'", build)
        self.assertIn("SEVENTWOS_WORKSPACE_SIGNTOOL_SUBJECT_NAME: ${{ steps.signing.outputs.mode == 'legacy'", build)

        verify = workflow[
            workflow.index("            - name: Assert Windows release artifacts are Authenticode signed"):workflow.index(
                "            - name: Upload Artifacts"
            )
        ]
        self.assertIn("if: inputs.require-signing", verify)
        self.assertIn("Get-AuthenticodeSignature", verify)
        self.assertIn("[System.Management.Automation.SignatureStatus]::Valid", verify)
        self.assertIn("TimeStamperCertificate", verify)
        self.assertIn("Get-ChildItem -Path './dist' -File -Filter 'Seventwos Workspace*.msi'", verify)
        self.assertIn("Get-ChildItem -Path './dist/win-*unpacked/Seventwos Workspace*.exe' -File", verify)
        self.assertIn("foreach ($artifact in @($installers + $executables))", verify)
        self.assertIn('CN=$escapedPublisher', verify)
        self.assertIn(
            '$addressPattern = "(^|,\\s*)(?:STREET|POSTALCODE|OID\\.2\\.5\\.4\\.9|OID\\.2\\.5\\.4\\.17)="',
            verify,
        )
        self.assertIn("$signature.SignerCertificate.Subject -match $addressPattern", verify)
        self.assertIn("contains a street address or postal code", verify)
        self.assertIn("Microsoft (?:Identity Verification|ID Verified)", verify)
        self.assertIn("Trusted Signing", verify)
        self.assertIn("$actualThumbprint -ne $expectedThumbprint", verify)
        self.assertIn("throw", verify)
        self.assertLess(
            workflow.index("            - name: Assert Windows release artifacts are Authenticode signed"),
            workflow.index("            - name: Upload Artifacts"),
        )

        manual = MANUAL_WORKFLOW.read_text(encoding="utf-8")
        manual_windows = manual[manual.index("\n    windows:\n"):manual.index("\n    macos:\n")]
        manual_macos = manual[manual.index("\n    macos:\n"):manual.index("\n    linux:\n")]
        self.assertNotIn("secrets:", manual_windows)
        self.assertNotIn("secrets: inherit", manual_windows)
        self.assertNotIn("id-token:", manual_windows)
        self.assertNotIn("secrets:", manual_macos)
        self.assertNotIn("secrets: inherit", manual_macos)
        for secret in (
            "SEVENTWOS_WORKSPACE_SIGNTOOL_",
            "AZURE_CLIENT_ID",
            "AZURE_TENANT_ID",
            "AZURE_SUBSCRIPTION_ID",
            "AZURE_SIGNING_",
            "SEVENTWOS_WORKSPACE_APPLE_TEAM_ID",
            "APPLE_ID",
            "APPLE_APP_SPECIFIC_PASSWORD",
            "APPLE_API_KEY",
            "APPLE_API_KEY_ID",
            "APPLE_API_ISSUER",
            "APPLE_KEYCHAIN",
            "APPLE_KEYCHAIN_PROFILE",
        ):
            self.assertNotIn(secret, manual)
        self.assertNotIn("windows-signed", manual)
        self.assertNotIn("sign-windows", manual)
        self.assertNotIn("require-signing", manual)
        self.assertNotIn("signing-mode", manual)
        self.assertNotIn("signing-environment", manual)
        self.assertNotIn("id-token:", manual)
        self.assertNotIn("azure/login@", manual)

    def test_release_upload_is_tag_gated_and_oidc_only(self) -> None:
        workflow = RELEASE_WORKFLOW.read_text(encoding="utf-8")
        self.assertIn('tags: ["desktop-v*"]', workflow)
        self.assertNotIn('tags: ["v*"]', workflow)
        self.assertIn(
            '[[ "$TAG" =~ ^desktop-v(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\\.[0-9A-Za-z-]+)*)?$ ]]',
            workflow,
        )
        publish = workflow.index("    publish:")
        self.assertGreater(workflow.index("id-token: write", publish), publish)
        self.assertIn("environment: desktop-release", workflow[publish:])
        self.assertNotIn("pull_request_target", workflow)
        self.assertIn('printf \'prerelease=%s\\n\' "$PRERELEASE" >> "$GITHUB_OUTPUT"', workflow)
        self.assertIn('VERSION="${TAG#desktop-v}"', workflow)
        self.assertIn('git merge-base --is-ancestor "$TAG_SHA" origin/main', workflow)
        self.assertIn("--resolve-selection", workflow)
        self.assertNotIn(".selectedBundle.evidenceId", workflow)
        self.assertNotIn(".humanReview.status", workflow)
        self.assertIn("scripts/release/scan-secrets.sh", workflow)
        self.assertIn("--release", workflow)
        self.assertIn("--source-metadata compliance-generation.json", workflow)
        native_integrity = next(line.strip() for line in workflow.splitlines() if "NATIVE_INTEGRITY=" in line)
        self.assertIn("jq -r .nativeSource.integrity .seventwos/release-compliance.json", native_integrity)
        self.assertIn("openssl dgst -sha512 -binary compliance-inputs/matrix-seshat.tgz", workflow)
        validation = WORKFLOW.read_text(encoding="utf-8")
        self.assertIn("python3 -m unittest discover -s scripts/release -p 'test_*.py' -v", validation)
        self.assertIn("cmp release/source.tar.gz release/source-replay.tar.gz", workflow)
        self.assertIn("sha256sum source.tar.gz *.msi *.dmg *.deb release-manifest.json > SHA256SUMS", workflow)
        self.assertIn("Publish versioned download manifest", workflow)
        self.assertIn('--name "v$VERSION/manifest-${{ steps.manifest.outputs.channel }}.json"', workflow)
        self.assertGreaterEqual(workflow.count("--overwrite false"), 2)
        self.assertNotIn("VERSIONED_OVERWRITE", workflow)
        self.assertNotIn("if: steps.stage.outputs.prerelease != 'true'", workflow)
        self.assertIn("Publish current channel manifest", workflow)
        self.assertIn('--name "manifest-${{ steps.manifest.outputs.channel }}.json"', workflow)
        self.assertIn("--overwrite true", workflow)
        self.assertNotIn("SEVENTWOS_WORKSPACE_SIGNTOOL_SUBJECT_NAME", workflow)
        for secret in ("AZURE_CLIENT_ID", "AZURE_TENANT_ID", "AZURE_SUBSCRIPTION_ID"):
            self.assertIn(secret, workflow[publish:])
        self.assertIn("SEVENTWOS_WORKSPACE_APPLE_TEAM_ID", workflow)

    def test_sidecar_staging_is_conditional_when_sidecar_url_unset(self) -> None:
        prepare = (ROOT / ".github/workflows/build_desktop_prepare.yaml").read_text(encoding="utf-8")
        self.assertIn("if: ${{ vars.SIDECAR_URL != '' }}", prepare)
        self.assertIn("SIDECAR_URL: ${{ vars.SIDECAR_URL }}", prepare)
        self.assertIn(
            'echo "expected=true" > apps/desktop/local-inference.expected',
            prepare,
        )
        self.assertIn(
            'echo "expected=false" > apps/desktop/local-inference.expected',
            prepare,
        )
        self.assertIn("apps/desktop/local-inference.expected", prepare)
        self.assertIn("if-no-files-found: error", prepare)
        self.assertNotIn("if-no-files-found: ignore", prepare)

        for name in (
            "build_desktop_windows.yaml",
            "build_desktop_macos.yaml",
            "build_desktop_linux.yaml",
        ):
            wf = (ROOT / ".github/workflows" / name).read_text(encoding="utf-8")
            self.assertIn("if [ ! -f local-inference.expected ]; then", wf, name)
            self.assertIn("expected=true)", wf, name)
            self.assertIn("if [ ! -f local-inference.tar ]; then", wf, name)
            self.assertIn("expected=false)", wf, name)
            self.assertIn("Skipping local-inference unpack (expected=false)", wf, name)

            step_block = wf.split("- name: Unpack staged local-inference resources", 1)[1].split(
                "rm -rf local-inference", 1
            )[0]
            script = textwrap.dedent(step_block.split("run: |\n", 1)[1])

            with tempfile.TemporaryDirectory() as tmpdir:
                tmp = Path(tmpdir)
                missing_marker = subprocess.run(
                    ["bash", "-c", script], cwd=tmp, capture_output=True, text=True
                )
                self.assertNotEqual(missing_marker.returncode, 0, name)

                (tmp / "local-inference.expected").write_text("expected=true\n", encoding="utf-8")
                expected_true_missing_tar = subprocess.run(
                    ["bash", "-c", script], cwd=tmp, capture_output=True, text=True
                )
                self.assertNotEqual(expected_true_missing_tar.returncode, 0, name)

                (tmp / "local-inference.expected").write_text("expected=invalid\n", encoding="utf-8")
                invalid_marker = subprocess.run(
                    ["bash", "-c", script], cwd=tmp, capture_output=True, text=True
                )
                self.assertNotEqual(invalid_marker.returncode, 0, name)

                (tmp / "local-inference.expected").write_text("expected=false\n", encoding="utf-8")
                (tmp / "local-inference.tar").write_bytes(b"unexpected")
                unexpected_tar = subprocess.run(
                    ["bash", "-c", script], cwd=tmp, capture_output=True, text=True
                )
                self.assertNotEqual(unexpected_tar.returncode, 0, name)

                (tmp / "local-inference.tar").unlink()
                expected_false_no_tar = subprocess.run(
                    ["bash", "-c", script], cwd=tmp, capture_output=True, text=True
                )
                self.assertEqual(expected_false_no_tar.returncode, 0, name)
                self.assertFalse((tmp / "local-inference.expected").exists(), name)


if __name__ == "__main__":
    unittest.main()
