#!/usr/bin/env python3

from __future__ import annotations

import base64
import argparse
import hashlib
import io
import json
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from scripts.release import compliance

SCRIPT = Path(__file__).with_name("compliance.py")
PROJECT_ROOT = Path(__file__).resolve().parents[2]
POLICY = json.loads((PROJECT_ROOT / "release/compliance-policy.json").read_text(encoding="utf-8"))


def run(*arguments: object, check: bool = True) -> subprocess.CompletedProcess[str]:
    command = [sys.executable, str(SCRIPT), *(str(argument) for argument in arguments)]
    result = subprocess.run(command, text=True, capture_output=True, check=False)
    if check and result.returncode:
        raise AssertionError(f"{' '.join(command)}\n{result.stderr}")
    return result


class ComplianceFixture:
    def __init__(self, directory: Path):
        self.root = directory / "repository"
        self.root.mkdir()
        (self.root / "apps/desktop/hak").mkdir(parents=True)
        (self.root / "apps/desktop/scripts").mkdir(parents=True)
        (self.root / ".github/workflows").mkdir(parents=True)
        (self.root / ".seventwos/evidence").mkdir(parents=True)
        (self.root / "patches").mkdir(parents=True)
        (self.root / "release").mkdir(parents=True)
        (self.root / "scripts/release").mkdir(parents=True)
        (self.root / ".gitleaks.toml").write_text("[extend]\nuseDefault = true\n", encoding="utf-8")
        self.secret_report = directory / "gitleaks-report.json"

        version = "1.2.3"
        self.package = {
            "name": "seventwos-workspace-desktop",
            "version": version,
            "repository": {"url": "https://github.com/seventwos-hq/usr-workspace-desktop"},
            "hakDependencies": {"matrix-seshat": "5.0.0"},
        }
        (self.root / "apps/desktop/package.json").write_text(json.dumps(self.package), encoding="utf-8")
        (self.root / "package.json").write_text("{}\n", encoding="utf-8")
        (self.root / "pnpm-lock.yaml").write_text("lockfileVersion: '9'\n", encoding="utf-8")
        (self.root / "pnpm-workspace.yaml").write_text("packages: []\n", encoding="utf-8")
        (self.root / "apps/desktop/electron-builder.ts").write_text("export default {};\n", encoding="utf-8")
        (self.root / "apps/desktop/hak/input.txt").write_text("native input\n", encoding="utf-8")
        (self.root / "apps/desktop/scripts/build.ts").write_text("export {};\n", encoding="utf-8")
        (self.root / "patches/input.patch").write_text("---\n+++\n", encoding="utf-8")
        (self.root / ".github/workflows/build.yml").write_text("name: build\n", encoding="utf-8")
        (self.root / "scripts/release/compliance.py").write_text("# fixture\n", encoding="utf-8")
        (self.root / "LICENSE-AGPL-3.0").write_text("AGPL-3.0\n", encoding="utf-8")
        (self.root / "NOTICE").write_text("Element upstream notice\n", encoding="utf-8")
        (self.root / "THIRD_PARTY_NOTICES.md").write_text("Element dependencies\n", encoding="utf-8")
        (self.root / "SOURCE_OFFER.md").write_text(
            "Seventwos Workspace for Desktop 1.2.3\n"
            "https://downloads.seventwos.com/v1.2.3/source.tar.gz\n",
            encoding="utf-8",
        )

        self.policy = json.loads(json.dumps(POLICY))
        seshat = b"native source fixture\n"
        self.seshat = directory / "matrix-seshat.tgz"
        self.seshat.write_bytes(seshat)
        self.policy["nativeSources"]["matrix-seshat"]["integrity"] = "sha512-" + base64.b64encode(
            hashlib.sha512(seshat).digest()
        ).decode()
        self.policy_path = self.root / "release/compliance-policy.json"
        self.policy_path.write_text(json.dumps(self.policy), encoding="utf-8")

        self.upstream = directory / "element-web.tar.gz"
        self.upstream.write_bytes(b"upstream source fixture\n")
        provenance = {
            "repository": "element-hq/element-web",
            "commitSha": "a" * 40,
            "annotatedTagSha": "b" * 40,
        }
        selected = {
            "tag": "v9.8.7",
            "url": "https://example.invalid/element.tar.gz",
            "sha256": "c" * 64,
            "evidenceId": "approved",
        }
        candidate = {
            **{key: selected[key] for key in ("tag", "url", "sha256")},
            "signature": {
                "url": "https://example.invalid/element.tar.gz.asc",
                "sha256": "d" * 64,
                "keyUrl": "https://example.invalid/release-key.asc",
                "keySha256": "e" * 64,
                "status": "passed",
            },
            "provenance": provenance,
        }
        evidence = {
            "schemaVersion": 1,
            "evidenceId": "approved",
            "candidate": candidate,
            "evidence": {
                category: {"status": "passed", "artifacts": ["evidence"]}
                for category in ("capabilityDenial", "networkDestinations", "visual", "existingProfileMigration")
            },
            "productIntent": {"status": "approved"},
        }
        (self.root / ".seventwos/evidence/approved.json").write_text(json.dumps(evidence), encoding="utf-8")
        (self.root / ".seventwos/upstream-state.json").write_text(
            json.dumps(
                {
                    "schemaVersion": 1,
                    "selectedBundle": selected,
                    "humanReview": {"status": "approved"},
                }
            ),
            encoding="utf-8",
        )
        self._git("init")
        self._git("config", "user.email", "test@example.invalid")
        self._git("config", "user.name", "Test")
        self.commit()
        self.write_secret_report()

    def write_secret_report(self) -> None:
        raw_report = self.secret_report.with_name("gitleaks-raw.json")
        raw_report.write_text("[]\n", encoding="utf-8")
        compliance.seal_secret_report(
            argparse.Namespace(
                root=str(self.root),
                policy=str(self.policy_path),
                raw_report=str(raw_report),
                output=str(self.secret_report),
            )
        )

    def _git(self, *arguments: str) -> str:
        result = subprocess.run(
            ["git", *arguments],
            cwd=self.root,
            text=True,
            capture_output=True,
            check=True,
        )
        return result.stdout.strip()

    def commit(self) -> str:
        self._git("add", ".")
        self._git("commit", "-m", "fixture")
        if self.secret_report.exists():
            self.write_secret_report()
        return self._git("rev-parse", "HEAD")

    def arguments(self) -> tuple[object, ...]:
        return (
            "--root",
            self.root,
            "--policy",
            self.policy_path,
        )

    def build_archive(self, output: Path) -> subprocess.CompletedProcess[str]:
        return run(
            *self.arguments(),
            "archive",
            "--ref",
            "refs/tags/v1.2.3",
            "--upstream-archive",
            self.upstream,
            "--upstream-commit",
            "a" * 40,
            "--seshat-archive",
            self.seshat,
            "--output",
            output,
            "--secret-report",
            self.secret_report,
        )


class CorrespondingSourceTests(unittest.TestCase):
    def test_archive_is_deterministic_and_contains_generation_manifest(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            fixture = ComplianceFixture(Path(temporary))
            first = Path(temporary) / "first.tar.gz"
            second = Path(temporary) / "second.tar.gz"
            fixture.build_archive(first)
            fixture.build_archive(second)
            self.assertEqual(first.read_bytes(), second.read_bytes())
            with tarfile.open(first, "r:gz") as archive:
                names = archive.getnames()
            self.assertTrue(any(name.endswith("/generation-manifest.json") for name in names))
            self.assertTrue(any(name.endswith("/repository.tar") for name in names))

    def test_archive_ignores_worktree_line_ending_conversion(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            fixture = ComplianceFixture(Path(temporary))
            fixture._git("config", "core.autocrlf", "true")
            source = Path(temporary) / "source.tar.gz"
            fixture.build_archive(source)
            with tarfile.open(source, "r:gz") as archive:
                repository = archive.extractfile("seventwos-desktop-1.2.3/repository.tar")
                self.assertIsNotNone(repository)
                with tarfile.open(fileobj=io.BytesIO(repository.read()), mode="r:") as repository_archive:
                    notice = repository_archive.extractfile("repository/NOTICE").read()
            self.assertNotIn(b"\r\n", notice)

    def test_archive_rejects_repository_bytes_not_from_exact_commit(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            fixture = ComplianceFixture(Path(temporary))
            source = Path(temporary) / "source.tar.gz"
            fixture.build_archive(source)
            with tarfile.open(source, "r:gz") as archive:
                members = [
                    (member.name, archive.extractfile(member).read(), member.mode)
                    for member in archive.getmembers()
                ]
            prefix = "seventwos-desktop-1.2.3"
            replacement_repository = b"self-consistent but different tree\n"
            replacement: list[tuple[str, bytes, int]] = []
            for name, content, mode in members:
                if name == f"{prefix}/repository.tar":
                    content = replacement_repository
                elif name == f"{prefix}/generation-manifest.json":
                    manifest = json.loads(content)
                    manifest["repository"]["sha256"] = hashlib.sha256(replacement_repository).hexdigest()
                    content = compliance.canonical_json(manifest)
                replacement.append((name, content, mode))
            compliance.build_deterministic_source_archive(source, replacement)
            with self.assertRaisesRegex(
                compliance.ComplianceError,
                "does not match the exact tagged tree",
            ):
                compliance.validate_source_archive(
                    source,
                    fixture.root,
                    fixture.policy,
                    fixture._git("rev-parse", "HEAD"),
                )

    def test_archive_rejects_upstream_commit_mismatch(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            fixture = ComplianceFixture(Path(temporary))
            result = run(
                *fixture.arguments(),
                "archive",
                "--ref",
                "refs/tags/v1.2.3",
                "--upstream-archive",
                fixture.upstream,
                "--upstream-commit",
                "e" * 40,
                "--seshat-archive",
                fixture.seshat,
                "--output",
                Path(temporary) / "source.tar.gz",
                "--secret-report",
                fixture.secret_report,
                check=False,
            )
            self.assertEqual(result.returncode, 1)
            self.assertIn("approved bundle provenance", result.stderr)

    def test_archive_rejects_gitleaks_finding(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            fixture = ComplianceFixture(Path(temporary))
            original_load = compliance.load_json
            raw_report = Path(temporary) / "gitleaks-raw.json"
            raw_report.write_text("[]\n", encoding="utf-8")
            with mock.patch.object(
                compliance,
                "load_json",
                side_effect=lambda path: (
                    [{"RuleID": "generic-api-key"}] if Path(path) == raw_report else original_load(path)
                ),
            ):
                with self.assertRaisesRegex(compliance.ComplianceError, "Gitleaks reported 1"):
                    compliance.seal_secret_report(
                        argparse.Namespace(
                            root=str(fixture.root),
                            policy=str(fixture.policy_path),
                            raw_report=str(raw_report),
                            output=str(fixture.secret_report),
                        )
                    )

    def test_preflight_rejects_invalid_gitleaks_report(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            fixture = ComplianceFixture(Path(temporary))
            original_load = compliance.load_json
            with mock.patch.object(
                compliance,
                "load_json",
                side_effect=lambda path: {} if Path(path) == fixture.secret_report else original_load(path),
            ):
                with self.assertRaisesRegex(compliance.ComplianceError, "findings array"):
                    compliance.validate_secret_report(
                        fixture.root,
                        fixture.policy,
                        fixture._git("rev-parse", "HEAD"),
                        fixture.secret_report,
                    )

    def test_preflight_rejects_gitleaks_report_for_other_commit(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            fixture = ComplianceFixture(Path(temporary))
            report = json.loads(fixture.secret_report.read_text(encoding="utf-8"))
            report["commit"] = "f" * 40
            original_load = compliance.load_json
            with mock.patch.object(
                compliance,
                "load_json",
                side_effect=lambda path: report if Path(path) == fixture.secret_report else original_load(path),
            ):
                with self.assertRaisesRegex(compliance.ComplianceError, "does not match the release checkout"):
                    compliance.validate_secret_report(
                        fixture.root,
                        fixture.policy,
                        fixture._git("rev-parse", "HEAD"),
                        fixture.secret_report,
                    )

    def test_preflight_rejects_mismatched_release_tag(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            fixture = ComplianceFixture(Path(temporary))
            result = run(
                *fixture.arguments(),
                "preflight",
                "--ref",
                "refs/tags/v1.2.4",
                "--secret-report",
                fixture.secret_report,
                check=False,
            )
            self.assertEqual(result.returncode, 1)
            self.assertIn("does not match", result.stderr)

    def test_preflight_rejects_unapproved_web_bundle(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            fixture = ComplianceFixture(Path(temporary))
            state_path = fixture.root / ".seventwos/upstream-state.json"
            state = json.loads(state_path.read_text(encoding="utf-8"))
            state["humanReview"]["status"] = "pending"
            state_path.write_text(json.dumps(state), encoding="utf-8")
            fixture.commit()
            result = run(
                *fixture.arguments(),
                "preflight",
                "--release",
                "--ref",
                "refs/tags/v1.2.3",
                "--secret-report",
                fixture.secret_report,
                check=False,
            )
            self.assertEqual(result.returncode, 1)
            self.assertIn("human review is not approved", result.stderr)


def create_platform_records(fixture: ComplianceFixture, directory: Path) -> list[Path]:
    records: list[Path] = []
    for platform in fixture.policy["platforms"]:
        platform_directory = directory / f"{platform['platform']}-{platform['architecture']}"
        platform_directory.mkdir(parents=True)
        entries = []
        for index, suffix in enumerate(platform["requiredSuffixes"]):
            name = f"installer-{index}{suffix}"
            path = platform_directory / name
            path.write_bytes(f"{platform['platform']}-{suffix}".encode())
            entries.append(
                {
                    "path": name,
                    "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                    "bytes": path.stat().st_size,
                }
            )
        record = {
            "schemaVersion": 1,
            "platform": platform["platform"],
            "architecture": platform["architecture"],
            "version": fixture.package["version"],
            "sourceUrl": "https://downloads.seventwos.com/v1.2.3/source.tar.gz",
            "packagedNotices": {
                Path(name).name: hashlib.sha256((fixture.root / name).read_bytes()).hexdigest()
                for name in fixture.policy["packagedNotices"]
            },
            "artifacts": entries,
        }
        record_path = platform_directory / f"release-platform-{platform['platform']}-{platform['architecture']}.json"
        record_path.write_text(json.dumps(record), encoding="utf-8")
        records.append(record_path)
    return records


class ReleaseManifestTests(unittest.TestCase):
    def test_manifest_binds_every_platform_to_one_source_url(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            fixture = ComplianceFixture(Path(temporary))
            source = Path(temporary) / "source.tar.gz"
            fixture.build_archive(source)
            artifacts = Path(temporary) / "artifacts"
            create_platform_records(fixture, artifacts)
            manifest = Path(temporary) / "release-manifest.json"
            checksums = Path(temporary) / "SHA256SUMS"
            run(
                *fixture.arguments(),
                "manifest",
                "--artifacts",
                artifacts,
                "--source-archive",
                source,
                "--output",
                manifest,
                "--checksums",
                checksums,
                "--secret-report",
                fixture.secret_report,
            )
            published = json.loads(manifest.read_text(encoding="utf-8"))
            self.assertEqual(len(published["platforms"]), 5)
            self.assertEqual(
                {record["sourceUrl"] for record in published["platforms"]},
                {"https://downloads.seventwos.com/v1.2.3/source.tar.gz"},
            )
            self.assertTrue(
                all("/" in artifact["path"] for record in published["platforms"] for artifact in record["artifacts"])
            )

    def test_manifest_rejects_changed_installer(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            fixture = ComplianceFixture(Path(temporary))
            source = Path(temporary) / "source.tar.gz"
            fixture.build_archive(source)
            artifacts = Path(temporary) / "artifacts"
            records = create_platform_records(fixture, artifacts)
            records[0].parent.joinpath("installer-0.exe").write_bytes(b"tampered")
            result = run(
                *fixture.arguments(),
                "manifest",
                "--artifacts",
                artifacts,
                "--source-archive",
                source,
                "--output",
                Path(temporary) / "release-manifest.json",
                "--checksums",
                Path(temporary) / "SHA256SUMS",
                "--secret-report",
                fixture.secret_report,
                check=False,
            )
            self.assertEqual(result.returncode, 1)
            self.assertIn("installer hash mismatch", result.stderr)

    def test_publication_rejects_manifest_for_other_commit(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            fixture = ComplianceFixture(Path(temporary))
            source = Path(temporary) / "source.tar.gz"
            fixture.build_archive(source)
            artifacts = Path(temporary) / "artifacts"
            create_platform_records(fixture, artifacts)
            manifest_path = Path(temporary) / "release-manifest.json"
            checksums_path = Path(temporary) / "SHA256SUMS"
            run(
                *fixture.arguments(),
                "manifest",
                "--artifacts",
                artifacts,
                "--source-archive",
                source,
                "--output",
                manifest_path,
                "--checksums",
                checksums_path,
                "--secret-report",
                fixture.secret_report,
            )
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["repository"]["commit"] = "f" * 40
            publication = {
                "/release-manifest.json": json.dumps(manifest).encode(),
                "/SHA256SUMS": checksums_path.read_bytes(),
                "/source.tar.gz": source.read_bytes(),
            }
            checksums = compliance.parse_checksums(publication["/SHA256SUMS"])
            for relative in checksums:
                publication[f"/{relative}"] = publication.get(f"/{relative}")
            for path in artifacts.rglob("*"):
                if path.is_file() and not path.name.startswith("release-platform-"):
                    publication[f"/{path.relative_to(artifacts).as_posix()}"] = path.read_bytes()

            arguments = argparse.Namespace(
                root=str(fixture.root),
                policy=str(fixture.policy_path),
                ref="refs/tags/v1.2.3",
            )
            with (
                mock.patch.object(
                    compliance,
                    "fetch_publication",
                    side_effect=lambda url, *_args, **_kwargs: publication["/" + url.split("/v1.2.3/", 1)[1]],
                ),
                mock.patch.object(
                    compliance,
                    "publication_sha256",
                    side_effect=lambda url, *_args, **_kwargs: hashlib.sha256(
                        publication["/" + url.split("/v1.2.3/", 1)[1]]
                    ).hexdigest(),
                ),
            ):
                with self.assertRaisesRegex(compliance.ComplianceError, "does not match the tag checkout"):
                    compliance.verify_publication(arguments)


if __name__ == "__main__":
    unittest.main()
