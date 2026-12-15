import json, subprocess, sys, tempfile, unittest
from pathlib import Path
SCRIPT = Path(__file__).with_name("manifest.py")
class ReleaseManifestTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.root = Path(self.tmp.name); self.release = self.root / "release"; self.release.mkdir()
        for name in ("win-x64.msi", "win-arm64.msi", "macos.dmg", "linux-amd64.deb", "linux-arm64.deb", "source.tar.gz"): (self.release / name).write_bytes((name * 3).encode())
        self.private = self.root / "private.pem"; self.public = self.root / "public.pem"
        subprocess.run(["openssl", "genpkey", "-algorithm", "Ed25519", "-out", self.private], check=True, capture_output=True,timeout=15)
        subprocess.run(["openssl", "pkey", "-in", self.private, "-pubout", "-out", self.public], check=True, capture_output=True,timeout=15)
    def tearDown(self): self.tmp.cleanup()
    def tool(self, *args, success=True):
        result = subprocess.run([sys.executable, SCRIPT, *map(str, args)], capture_output=True,text=True,timeout=15)
        if success and result.returncode: self.fail(result.stderr)
        if not success: self.assertNotEqual(result.returncode, 0)
        return result
    def generate(self, channel="beta"):
        return json.loads(self.tool("generate", "--release-dir", self.release, "--base-url", "https://downloads.invalid", "--version", "2.0.0", "--channel", channel, "--key", self.private).stdout)
    def test_round_trip_and_determinism(self):
        first = self.generate(); second = self.generate(); self.assertEqual(first, second)
        self.assertIn("win-arm64", first["release"])
        self.assertIn("windows-arm64", first["release"])
        self.assertEqual(first["release"]["win-arm64"], first["release"]["windows-arm64"])
        path = self.root / "manifest.json"; path.write_text(json.dumps(first))
        self.assertIn("verified beta manifest 2.0.0", self.tool("verify", "--manifest", path, "--key", self.public, "--channel", "beta").stdout)
    def test_tamper_fails(self):
        document = self.generate(); document["version"] = "9.9.9"; path = self.root / "bad.json"; path.write_text(json.dumps(document))
        self.tool("verify", "--manifest", path, "--key", self.public, "--channel", "beta", success=False)
    def test_channel_mismatch_fails(self):
        path = self.root / "channel.json"; path.write_text(json.dumps(self.generate()))
        self.tool("verify", "--manifest", path, "--key", self.public, "--channel", "stable", success=False)
    def test_manifest_contains_expected_platform_set(self):
        manifest = self.generate()
        self.assertEqual(
            {"windows", "win-x64", "windows-x64", "win-arm64", "windows-arm64", "macos", "linux", "linux-amd64", "linux-arm64", "source"},
            set(manifest["release"]),
        )

    def test_manifest_binds_only_clean_source_metadata(self):
        metadata = self.root / "source-generation.json"
        metadata.write_text(
            json.dumps(
                {
                    "schemaVersion": 1,
                    "version": "2.0.0",
                    "sourceUrl": "https://downloads.invalid/v2.0.0/source.tar.gz",
                    "repository": {"commit": "a" * 40},
                    "credentialScan": {"result": "clean", "commit": "a" * 40, "findings": ["must-not-flow"]},
                }
            )
        )
        import io
        import tarfile

        def write_source_archive(names: list[str]) -> None:
            with tarfile.open(self.release / "source.tar.gz", "w:gz") as archive:
                for name in names:
                    content = metadata.read_bytes()
                    member = tarfile.TarInfo(name)
                    member.size = len(content)
                    archive.addfile(member, io.BytesIO(content))

        write_source_archive(["seventwos-desktop-2.0.0/generation-manifest.json"])
        document = json.loads(
            self.tool(
                "generate",
                "--release-dir",
                self.release,
                "--base-url",
                "https://downloads.invalid",
                "--version",
                "2.0.0",
                "--channel",
                "beta",
                "--source-metadata",
                metadata,
                "--expected-commit",
                "a" * 40,
            ).stdout
        )
        encoded = json.dumps(document)
        self.assertNotIn("findings", encoded)
        self.assertNotIn("must-not-flow", encoded)
        self.assertEqual("clean", document["correspondingSource"]["credentialScanResult"])

        mismatched = self.root / "mismatched-generation.json"
        mismatched.write_bytes(metadata.read_bytes() + b" ")
        result = self.tool(
            "generate",
            "--release-dir",
            self.release,
            "--base-url",
            "https://downloads.invalid",
            "--version",
            "2.0.0",
            "--channel",
            "beta",
            "--source-metadata",
            mismatched,
            "--expected-commit",
            "a" * 40,
            success=False,
        )
        self.assertIn("does not match the archive generation manifest", result.stderr)

        write_source_archive(
            [
                "seventwos-desktop-2.0.0/generation-manifest.json",
                "duplicate/generation-manifest.json",
            ]
        )
        result = self.tool(
            "generate",
            "--release-dir",
            self.release,
            "--base-url",
            "https://downloads.invalid",
            "--version",
            "2.0.0",
            "--channel",
            "beta",
            "--source-metadata",
            metadata,
            "--expected-commit",
            "a" * 40,
            success=False,
        )
        self.assertIn("exactly one generation manifest", result.stderr)

        result = self.tool(
            "generate",
            "--release-dir",
            self.release,
            "--base-url",
            "https://downloads.invalid",
            "--version",
            "2.0.0",
            "--channel",
            "beta",
            "--source-metadata",
            metadata,
            "--expected-commit",
            "b" * 40,
            success=False,
        )
        self.assertIn("source generation commit mismatch", result.stderr)

    def test_native_source_integrity_uses_sha512_sri(self):
        from scripts.release import source_archive

        native = self.root / "matrix-seshat.tgz"
        native.write_bytes(b"native source fixture\n")
        self.assertEqual(
            "sha512-ksiO8Bh8oF6SaRlh5X09EX+/6Eqwn4bhHeA+S7rX4X7I1HntS8cKhLhuxLGgTxG/sVgK4vB/CkMcHEv+Lf0mfg==",
            source_archive.sri_sha512(native),
        )

    def test_native_source_policy_must_match_committed_hak_dependency(self):
        from scripts.release import source_archive

        repo = self.root / "native-policy"
        (repo / "apps/desktop").mkdir(parents=True)
        package = repo / "apps/desktop/package.json"
        package.write_text('{"hakDependencies":{"matrix-seshat":"5.0.0"}}')
        subprocess.run(["git", "init", "-q", repo], check=True)
        # Throwaway fixture repo: never run the host's git hooks, which enforce an
        # environment-specific commit identity that a fixture commit cannot satisfy.
        subprocess.run(["git", "-C", repo, "config", "core.hooksPath", "/dev/null"], check=True)
        subprocess.run(["git", "-C", repo, "add", "."], check=True)
        subprocess.run(
            [
                "git",
                "-C",
                repo,
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "commit",
                "-qm",
                "native policy",
            ],
            check=True,
        )
        commit = subprocess.check_output(["git", "-C", repo, "rev-parse", "HEAD"], text=True).strip()
        policy = {"nativeSource": {"package": "matrix-seshat", "version": "5.0.0"}}
        self.assertEqual("5.0.0", source_archive.validate_native_policy(repo, commit, policy)["version"])

        policy["nativeSource"]["version"] = "6.0.0"
        with self.assertRaisesRegex(source_archive.ArchiveError, "does not match committed hakDependencies"):
            source_archive.validate_native_policy(repo, commit, policy)

    def test_approved_candidate_evidence_can_supply_release_selection(self):
        from scripts.release import source_archive
        import hashlib

        evidence_dir = self.root / ".seventwos/evidence/selected-element-web-v1.12.35"
        evidence_dir.mkdir(parents=True)
        approval = {
            "evidenceCommit": "",
            "evidenceId": "selected-element-web-v1.12.35",
            "tag": "v1.12.35",
            "url": "https://example.invalid/element.tar.gz",
            "sha256": "a" * 64,
            "status": "approved-for-selection-only",
        }
        policy = {"approvedUpstream": approval}
        state = {
            "candidateBundleEvidence": {
                "evidenceId": approval["evidenceId"],
                "tag": approval["tag"],
                "url": approval["url"],
                "sha256": approval["sha256"],
            },
            "selectedBundle": None,
            "humanReview": {"status": "pending-release-approval"},
        }
        evidence = {
            "evidenceId": approval["evidenceId"],
            "candidate": {
                "repository": "element-hq/element-web",
                "tag": approval["tag"],
                "url": approval["url"],
                "sha256": approval["sha256"],
                "provenance": {
                    "commitSha": "c" * 40,
                    "sourceArchive": {
                        "url": "https://example.invalid/element-web.tar.gz",
                        "sha256": "d" * 64,
                    },
                },
            },
            "evidence": {
                category: {"status": "passed"}
                for category in ("capabilityDenial", "networkDestinations", "visual", "existingProfileMigration")
            },
            "productIntent": {"status": "approved"},
        }
        (self.root / ".seventwos/upstream-state.json").write_text(json.dumps(state))
        evidence_path = self.root / f".seventwos/evidence/{approval['evidenceId']}.json"
        evidence_path.write_text(json.dumps(evidence))
        artifact = evidence_dir / "artifact.txt"
        artifact.write_bytes(b"verified")
        artifact_manifest = evidence_dir / "artifact-manifest.json"
        artifact_manifest.write_text(
            json.dumps(
                {
                    "evidenceId": approval["evidenceId"],
                    "artifacts": [
                        {
                            "path": str(artifact.relative_to(self.root)),
                            "sha256": hashlib.sha256(artifact.read_bytes()).hexdigest(),
                        }
                    ],
                }
            )
        )
        (self.root / ".seventwos/upstream-pin.json").write_text(
            json.dumps(
                {
                    "repository": "element-hq/element-web",
                    "tag": approval["tag"],
                    "url": "https://example.invalid/element-web.tar.gz",
                    "sha256": "d" * 64,
                }
            )
        )
        binding = {
            "event": "evidence-integrity-reconciled",
            "evidenceId": approval["evidenceId"],
            "evidenceSha256": hashlib.sha256(evidence_path.read_bytes()).hexdigest(),
            "artifactManifestPath": str(artifact_manifest.relative_to(self.root)),
            "artifactManifestSha256": hashlib.sha256(artifact_manifest.read_bytes()).hexdigest(),
        }
        (self.root / ".seventwos/upstream-ledger.jsonl").write_text(json.dumps(binding) + "\n")
        subprocess.run(["git", "init", "-q", self.root], check=True)
        # Throwaway fixture repo: never run the host's git hooks (see the fixture
        # identity note on the repo-based fixtures above).
        subprocess.run(["git", "-C", self.root, "config", "core.hooksPath", "/dev/null"], check=True)
        subprocess.run(["git", "-C", self.root, "add", ".seventwos"], check=True)
        subprocess.run(
            ["git", "-C", self.root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "evidence"],
            check=True,
        )
        approval["evidenceCommit"] = subprocess.check_output(
            ["git", "-C", self.root, "rev-parse", "HEAD"],
            text=True,
        ).strip()
        current_commit = approval["evidenceCommit"]
        selected, candidate, resolved_path = source_archive.selected_bundle(self.root, policy, current_commit)
        self.assertEqual(approval["sha256"], selected["sha256"])
        self.assertEqual(approval["tag"], candidate["tag"])
        self.assertEqual(".seventwos/evidence/selected-element-web-v1.12.35.json", resolved_path)

        pin_path = self.root / ".seventwos/upstream-pin.json"
        pin = json.loads(pin_path.read_text())
        pin["sha256"] = "e" * 64
        pin_path.write_text(json.dumps(pin))
        subprocess.run(["git", "-C", self.root, "add", ".seventwos/upstream-pin.json"], check=True)
        subprocess.run(
            ["git", "-C", self.root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "pin drift"],
            check=True,
        )
        current_commit = subprocess.check_output(
            ["git", "-C", self.root, "rev-parse", "HEAD"],
            text=True,
        ).strip()
        with self.assertRaisesRegex(source_archive.ArchiveError, "web build pin"):
            source_archive.selected_bundle(self.root, policy, current_commit)
        pin["sha256"] = "d" * 64
        pin_path.write_text(json.dumps(pin))
        subprocess.run(["git", "-C", self.root, "add", ".seventwos/upstream-pin.json"], check=True)
        subprocess.run(
            ["git", "-C", self.root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "restore pin"],
            check=True,
        )
        current_commit = subprocess.check_output(
            ["git", "-C", self.root, "rev-parse", "HEAD"],
            text=True,
        ).strip()

        artifact.write_bytes(b"tampered")
        subprocess.run(["git", "-C", self.root, "add", str(artifact.relative_to(self.root))], check=True)
        subprocess.run(
            ["git", "-C", self.root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "tamper artifact"],
            check=True,
        )
        current_commit = subprocess.check_output(
            ["git", "-C", self.root, "rev-parse", "HEAD"],
            text=True,
        ).strip()
        with self.assertRaisesRegex(source_archive.ArchiveError, "artifact hash mismatch"):
            source_archive.selected_bundle(self.root, policy, current_commit)

        approval["sha256"] = "b" * 64
        with self.assertRaisesRegex(source_archive.ArchiveError, "digest differs from TCP approval"):
            source_archive.selected_bundle(self.root, policy, current_commit)
    def test_invalid_base_url_components_fail(self):
        invalid = (
            "https://user@example.invalid",
            "https://user:pass@example.invalid",
            "https://downloads.invalid/path?channel=beta",
            "https://downloads.invalid/path#fragment",
            "https://",
            "https:///missing-host",
        )
        for base_url in invalid:
            with self.subTest(base_url=base_url):
                result = self.tool("generate", "--release-dir", self.release, "--base-url", base_url, "--version", "2.0.0", "--channel", "stable", "--key", self.private, success=False)
                self.assertIn("base URL must", result.stderr)

    def test_malformed_base_url_does_not_escape_parser_errors(self):
        invalid = ("https://[broken", "https://[::1", "https://example.invalid:abc")
        for base_url in invalid:
            with self.subTest(base_url=base_url):
                result = self.tool("generate", "--release-dir", self.release, "--base-url", base_url, "--version", "2.0.0", "--channel", "stable", "--key", self.private, success=False)
                self.assertIn("base URL must", result.stderr)

    def test_invalid_hostname_syntax_fails(self):
        invalid = ("a_b.invalid", "bad host.invalid", "-bad.invalid", "bad-.invalid", "bad..invalid", ".leading.invalid", "trailing.invalid.", chr(127).join(("bad", "host.invalid")), "256.1.1.1")
        for hostname in invalid:
            with self.subTest(hostname=hostname):
                self.tool("generate", "--release-dir", self.release, "--base-url", f"https://{hostname}", "--version", "2.0.0", "--channel", "stable", "--key", self.private, success=False)

    def test_valid_hostname_and_ip_literals_are_accepted(self):
        for hostname in ("example.invalid", "cdn-1.example.invalid", "127.0.0.1", "[2001:db8::1]", "xn--bcher-kva.example"):
            with self.subTest(hostname=hostname):
                self.tool("generate", "--release-dir", self.release, "--base-url", f"https://{hostname}", "--version", "2.0.0", "--channel", "stable", "--key", self.private)

    def test_invalid_port_syntax_and_ranges_fail(self):
        for base_url in ("https://example.invalid:", "https://[2001:db8::1]:", "https://example.invalid:0", "https://example.invalid:-1", "https://example.invalid:65536"):
            with self.subTest(base_url=base_url):
                self.tool("generate", "--release-dir", self.release, "--base-url", base_url, "--version", "2.0.0", "--channel", "stable", "--key", self.private, success=False)

    def test_empty_query_and_fragment_markers_fail(self):
        for base_url in ("https://example.invalid?", "https://example.invalid#"):
            with self.subTest(base_url=base_url):
                self.tool("generate", "--release-dir", self.release, "--base-url", base_url, "--version", "2.0.0", "--channel", "stable", "--key", self.private, success=False)

    def test_whitespace_and_ascii_controls_in_base_url_fail_cleanly(self):
        invalid = (
            " https://downloads.invalid",
            "https://downloads.invalid ",
            "https://downloads.invalid/\npath",
            "https://downloads.invalid/\rpath",
            "https://downloads.invalid/\tpath",
            "https://downloads.invalid/bad path",
            "https://downloads.invalid/\x7fpath",
        )
        for base_url in invalid:
            with self.subTest(base_url=base_url):
                result = self.tool("generate", "--release-dir", self.release, "--base-url", base_url, "--version", "2.0.0", "--channel", "stable", "--key", self.private, success=False)
                self.assertIn("base URL must", result.stderr)

    def test_non_https_base_url_fails(self):
        result = self.tool("generate", "--release-dir", self.release, "--base-url", "http://downloads.invalid", "--version", "2.0.0", "--channel", "stable", "--key", self.private, success=False)
        self.assertIn("base URL must use https", result.stderr)

    def test_missing_artifact_fails(self):
        (self.release / "macos.dmg").unlink()
        self.tool("generate", "--release-dir", self.release, "--base-url", "https://downloads.invalid", "--version", "2.0.0", "--channel", "stable", "--key", self.private, success=False)
    def rollback_result(self, missing=None):
        manifest = self.generate("stable")
        fake_bin = self.root / "bin"
        fake_bin.mkdir(exist_ok=True)
        az = fake_bin / "az"
        az.write_text("""#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "$AZ_LOG"
if [[ "$1 $2 $3" == "storage blob download" ]]; then
  cp "$FIXTURE_MANIFEST" "${@: -4:1}"
  exit 0
fi
if [[ "$1 $2 $3" == "storage blob exists" ]]; then
  name=""
  while (($#)); do
    if [[ "$1" == --name ]]; then name=$2; break; fi
    shift
  done
  [[ "$name" != "$MISSING_BLOB" ]] && printf 'true\\n' || printf 'false\\n'
  exit 0
fi
if [[ "$1 $2 $3" == "storage blob upload" ]]; then exit 0; fi
exit 2
""")
        az.chmod(0o755)
        fixture = self.root / "rollback-fixture.json"
        fixture.write_text(json.dumps(manifest))
        log = self.root / "az.log"
        env = dict(__import__("os").environ)
        repo = Path(__file__).resolve().parents[2]
        scripts = self.root / "scripts"
        scripts.symlink_to(repo / "scripts", target_is_directory=True)
        env.update(AZURE_STORAGE_ACCOUNT="account", AZURE_STORAGE_CONTAINER="container", FIXTURE_MANIFEST=str(fixture), AZ_LOG=str(log), MISSING_BLOB=missing or "", PATH=f"{fake_bin}:{env['PATH']}")
        result = subprocess.run(
            [Path(__file__).with_name("rollback.sh"), "stable", "2.0.0", self.public],
            cwd=self.root, env=env, capture_output=True, text=True, timeout=15,
        )
        return result, log.read_text() if log.exists() else ""
    def test_rollback_checks_every_manifest_blob_before_upload(self):
        result, log = self.rollback_result()
        self.assertEqual(0, result.returncode, result.stderr)
        for filename in ("win-x64.msi", "win-arm64.msi", "macos.dmg", "linux-amd64.deb", "linux-arm64.deb", "source.tar.gz"):
            self.assertIn(f"--name v2.0.0/{filename}", log)
        self.assertIn("blob upload", log)
    def test_rollback_does_not_upload_when_manifest_blob_is_missing(self):
        result, log = self.rollback_result("v2.0.0/linux-arm64.deb")
        self.assertNotEqual(0, result.returncode)
        self.assertIn("rollback blob missing", result.stderr)
        self.assertNotIn("blob upload", log)
    def test_source_archive_is_reproducible_and_preserves_executable_bits(self):
        repo = self.root / "repo"
        (repo / "apps/desktop/src").mkdir(parents=True)
        (repo / ".seventwos").mkdir(parents=True)
        (repo / "scripts/release").mkdir(parents=True)
        for name in (
            "LICENSE-AGPL-3.0",
            "NOTICE",
            "THIRD_PARTY_NOTICES.md",
            "SOURCE_OFFER.md",
            "apps/desktop/src/updater.ts",
            "run.sh",
        ):
            path = repo / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("Element fixture\nSeventwos Workspace for Desktop 1.2.3\nhttps://downloads.invalid/v1.2.3/source.tar.gz\n")
        (repo / "apps/desktop/package.json").write_text('{"version":"1.2.3"}')
        (repo / "scripts/release/gitleaks-allowlist.json").write_text(
            '{"schemaVersion":1,"approvedFindings":[]}\n'
        )
        policy = {
            "schemaVersion": 1,
            "sourceBaseUrl": "https://downloads.invalid",
            "notices": ["LICENSE-AGPL-3.0", "NOTICE", "THIRD_PARTY_NOTICES.md", "SOURCE_OFFER.md"],
            "requiredPaths": ["LICENSE-AGPL-3.0", "apps/desktop/package.json", "apps/desktop/src/updater.ts"],
            "secretScanner": {
                "name": "gitleaks",
                "version": "8.30.1",
                "allowlist": "scripts/release/gitleaks-allowlist.json",
            },
        }
        (repo / ".seventwos/release-compliance.json").write_text(json.dumps(policy))
        (repo / "run.sh").chmod(0o755)
        subprocess.run(["git", "init", "-q", repo], check=True)
        # Throwaway fixture repo: never run the host's git hooks, which enforce an
        # environment-specific commit identity that a fixture commit cannot satisfy.
        subprocess.run(["git", "-C", repo, "config", "core.hooksPath", "/dev/null"], check=True)
        subprocess.run(["git", "-C", repo, "add", "."], check=True)
        commit_env = dict(__import__("os").environ)
        commit_env.update(GIT_AUTHOR_DATE="2000-01-01T00:00:00Z", GIT_COMMITTER_DATE="2000-01-01T00:00:00Z")
        subprocess.run(
            ["git", "-C", repo, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture"],
            check=True,
            env=commit_env,
        )
        commit = subprocess.check_output(["git", "-C", repo, "rev-parse", "HEAD"], text=True).strip()
        fixture_commit = "7119269292cca225e177239622a1319481e4c3a4"
        self.assertEqual(fixture_commit, commit)
        status = self.root / "gitleaks-status.json"
        allowlist_digest = "66235593ee7aab9d8d6adf54471c4e6cb972d6c2fed6e6e64dccb6a2a00d1a65"
        subprocess.run(
            [
                "bash",
                "-c",
                'jq -n --arg commit "$1" --arg digest "$2" \'{schemaVersion:1,commit:$commit,scanner:"gitleaks",version:"8.30.1",allowlist:"scripts/release/gitleaks-allowlist.json",allowlistDigest:$digest,result:"clean"}\' > "$3"',
                "status-fixture",
                fixture_commit,
                allowlist_digest,
                str(status),
            ],
            check=True,
        )
        outputs = [self.root / "source-one.tar.gz", self.root / "source-two.tar.gz"]
        for output in outputs:
            subprocess.run(
                [
                    sys.executable,
                    Path(__file__).with_name("source_archive.py"),
                    "--root",
                    repo,
                    "--output",
                    output,
                    "--scan-status",
                    status,
                    "--check",
                ],
                check=True, capture_output=True, text=True, timeout=15,
            )
        self.assertEqual(outputs[0].read_bytes(), outputs[1].read_bytes())
        import tarfile
        with tarfile.open(outputs[0], "r:gz") as archive:
            repository_member = next(member for member in archive.getmembers() if member.name.endswith("/repository.tar"))
            with tarfile.open(fileobj=archive.extractfile(repository_member), mode="r:") as repository:
                self.assertTrue(repository.getmember("repository/run.sh").mode & 0o111)
                self.assertFalse(repository.getmember("repository/LICENSE-AGPL-3.0").mode & 0o111)
        dirty_status = json.loads(status.read_text())
        dirty_status["result"] = "findings"
        status.write_text(json.dumps(dirty_status))
        result = subprocess.run(
            [
                sys.executable,
                Path(__file__).with_name("source_archive.py"),
                "--root",
                repo,
                "--output",
                self.root / "dirty-source.tar.gz",
                "--scan-status",
                status,
                "--check",
            ],
            capture_output=True,
            text=True,
            timeout=15,
        )
        self.assertNotEqual(0, result.returncode)
        status.write_text(json.dumps({**dirty_status, "result": "clean"}))

        for staged in (False, True):
            notice_path = repo / "NOTICE"
            original_notice = subprocess.check_output(["git", "-C", repo, "show", "HEAD:NOTICE"])
            notice_path.write_bytes(original_notice + b"\nunscanned change\n")
            if staged:
                subprocess.run(["git", "-C", repo, "add", "NOTICE"], check=True)
            result = subprocess.run(
                [
                    sys.executable,
                    Path(__file__).with_name("source_archive.py"),
                    "--root",
                    repo,
                    "--output",
                    self.root / f"dirty-{'staged' if staged else 'working'}.tar.gz",
                    "--scan-status",
                    status,
                    "--check",
                ],
                capture_output=True,
                text=True,
                timeout=15,
            )
            self.assertNotEqual(0, result.returncode)
            self.assertIn("tracked working tree and index must be clean", result.stdout + result.stderr)
            subprocess.run(["git", "-C", repo, "reset", "--hard", "HEAD"], check=True, capture_output=True)
if __name__ == "__main__": unittest.main()
