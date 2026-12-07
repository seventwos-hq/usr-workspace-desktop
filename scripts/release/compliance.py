#!/usr/bin/env python3
"""Generate and validate Seventwos Desktop release-integrity artifacts."""

from __future__ import annotations

import argparse
import base64
import gzip
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tarfile
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path, PurePosixPath
from typing import Any

SCHEMA_VERSION = 1
TAG_PATTERN = re.compile(r"^v(\d+\.\d+\.\d+)$")


class ComplianceError(Exception):
    pass


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ComplianceError(message)


def load_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise ComplianceError(f"{path}: {error}") from error


def canonical_json(value: Any) -> bytes:
    return (json.dumps(value, indent=2, sort_keys=True, ensure_ascii=True) + "\n").encode()


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def run(command: list[str], *, cwd: Path, env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(command, cwd=cwd, env=env, text=True, capture_output=True, check=True)
    except (OSError, subprocess.CalledProcessError) as error:
        detail = error.stderr.strip() if isinstance(error, subprocess.CalledProcessError) and error.stderr else str(error)
        raise ComplianceError(f"command failed: {' '.join(command)}: {detail}") from error


def run_bytes(command: list[str], *, cwd: Path) -> bytes:
    result = subprocess.run(command, cwd=cwd, capture_output=True, check=False)
    if result.returncode:
        detail = result.stderr.decode(errors="replace").strip()
        raise ComplianceError(f"command failed: {' '.join(command)}: {detail}")
    return result.stdout


def git_paths(root: Path, commit: str) -> list[str]:
    output = run(["git", "ls-tree", "-r", "--name-only", commit], cwd=root).stdout
    return sorted(path for path in output.splitlines() if path)


def source_url(policy: dict[str, Any], version: str) -> str:
    return f"{policy['sourceBaseUrl']}/v{version}/source.tar.gz"


def parse_tag(ref: str) -> str:
    if ref.startswith("refs/tags/"):
        ref = ref.removeprefix("refs/tags/")
    match = TAG_PATTERN.fullmatch(ref)
    require(match is not None, f"release ref must be an immutable vX.Y.Z tag, got {ref!r}")
    return match.group(1)


def get_policy(root: Path, path: str | None = None) -> dict[str, Any]:
    policy = load_json(Path(path) if path else root / "release/compliance-policy.json")
    require(isinstance(policy, dict) and policy.get("schemaVersion") == SCHEMA_VERSION, "unsupported compliance policy")
    return policy


def get_release_version(root: Path) -> str:
    package = load_json(root / "apps/desktop/package.json")
    version = package.get("version")
    require(isinstance(version, str) and TAG_PATTERN.fullmatch(f"v{version}"), "desktop package version is not X.Y.Z")
    return version


def validate_notices(root: Path, policy: dict[str, Any], version: str) -> None:
    for relative in policy.get("packagedNotices", ()):
        path = root / relative
        require(path.is_file(), f"missing required notice: {relative}")

    expected_url = source_url(policy, version)
    source_offer = (root / "SOURCE_OFFER.md").read_text(encoding="utf-8")
    require(expected_url in source_offer, f"SOURCE_OFFER.md must contain {expected_url}")
    require(
        f"Seventwos Workspace for Desktop {version}" in source_offer,
        "SOURCE_OFFER.md version does not match package.json",
    )

    for path in (root / "NOTICE", root / "THIRD_PARTY_NOTICES.md"):
        require("Element" in path.read_text(encoding="utf-8"), f"{path.name} must preserve upstream attribution")


def validate_tracked_source(root: Path, policy: dict[str, Any], commit: str) -> list[str]:
    paths = git_paths(root, commit)
    for required in policy["repository"]["requiredPaths"]:
        require(any(path == required or path.startswith(f"{required}/") for path in paths), f"commit is missing required source path: {required}")

    forbidden_names = set(policy["repository"]["forbiddenTrackedNames"])
    forbidden_suffixes = tuple(policy["repository"]["forbiddenTrackedSuffixes"])
    for path in paths:
        name = PurePosixPath(path).name
        require(name not in forbidden_names, f"forbidden tracked credential file: {path}")
        require(not path.endswith(forbidden_suffixes), f"forbidden tracked credential file: {path}")

    return paths


def validate_clean_tracked_tree(root: Path, commit: str) -> None:
    head = run(["git", "rev-parse", "HEAD"], cwd=root).stdout.strip()
    require(head == commit, f"release commit must be HEAD ({commit} requested, {head} checked out)")
    tracked_changes = run(["git", "status", "--short", "--untracked-files=no"], cwd=root).stdout
    require(not tracked_changes.strip(), "tracked working tree must be clean before release validation")


def validate_secret_report(root: Path, policy: dict[str, Any], commit: str, report_path: Path) -> dict[str, Any]:
    scanner = policy.get("secretScanner")
    require(isinstance(scanner, dict), "secret scanner policy is missing")
    require(scanner.get("name") == "gitleaks", "release requires the maintained Gitleaks scanner")
    version = scanner.get("version")
    require(isinstance(version, str) and version, "secret scanner version is not pinned")
    url = scanner.get("url")
    digest = scanner.get("sha256")
    require(isinstance(url, str) and f"/v{version}/" in url, "secret scanner URL is not pinned to its version")
    require(isinstance(digest, str) and re.fullmatch(r"[0-9a-f]{64}", digest), "secret scanner SHA-256 is not pinned")
    config_relative = scanner.get("config")
    require(isinstance(config_relative, str), "secret scanner config path is not pinned")
    config_path = root / config_relative
    require(config_path.is_file(), "secret scanner config is missing")
    report = load_json(report_path)
    require(isinstance(report, dict), "sealed Gitleaks report must be a JSON object")
    findings = report.get("findings")
    require(isinstance(findings, list), "sealed Gitleaks report must contain a findings array")
    require(not findings, f"Gitleaks reported {len(findings)} possible credential(s)")
    require(report.get("schemaVersion") == SCHEMA_VERSION, "sealed Gitleaks report schema is unsupported")
    require(report.get("commit") == commit, "Gitleaks report commit does not match the release checkout")
    require(report.get("scanner") == scanner["name"], "Gitleaks report scanner does not match policy")
    require(report.get("version") == version, "Gitleaks report version does not match policy")
    require(report.get("config") == config_relative, "Gitleaks report config path does not match policy")
    require(report.get("configDigest") == sha256(config_path), "Gitleaks report config hash does not match the checkout")
    return {
        "scanner": scanner["name"],
        "version": version,
        "commit": commit,
        "config": config_relative,
        "configDigest": sha256(config_path),
        "reportDigest": sha256(report_path),
        "result": "clean",
    }


def seal_secret_report(args: argparse.Namespace) -> None:
    root = Path(args.root).resolve()
    policy = get_policy(root, args.policy)
    scanner = policy.get("secretScanner")
    require(isinstance(scanner, dict), "secret scanner policy is missing")
    raw = load_json(Path(args.raw_report).resolve())
    require(isinstance(raw, list), "Gitleaks raw report must be a JSON array")
    require(not raw, f"Gitleaks reported {len(raw)} possible credential(s)")
    commit = run(["git", "rev-parse", "HEAD"], cwd=root).stdout.strip()
    validate_clean_tracked_tree(root, commit)
    config_relative = scanner["config"]
    config_path = root / config_relative
    report = {
        "schemaVersion": SCHEMA_VERSION,
        "commit": commit,
        "scanner": scanner["name"],
        "version": scanner["version"],
        "config": config_relative,
        "configDigest": sha256(config_path),
        "findings": [],
    }
    Path(args.output).resolve().write_bytes(canonical_json(report))


def get_selected_bundle(root: Path) -> dict[str, Any]:
    state_path = root / ".seventwos/upstream-state.json"
    state = load_json(state_path)
    require(state.get("humanReview", {}).get("status") == "approved", "upstream bundle human review is not approved")
    selected = state.get("selectedBundle")
    require(isinstance(selected, dict), "no approved upstream web bundle is selected")
    evidence_id = selected.get("evidenceId")
    require(isinstance(evidence_id, str) and evidence_id, "selected bundle is missing its evidence ID")
    evidence_path = root / ".seventwos/evidence" / f"{evidence_id}.json"
    evidence = load_json(evidence_path)
    require(evidence.get("evidenceId") == evidence_id, "selected bundle evidence ID mismatch")
    candidate = evidence.get("candidate")
    require(isinstance(candidate, dict), "selected bundle evidence has no candidate")
    for field in ("tag", "url", "sha256"):
        require(selected.get(field) == candidate.get(field), f"selected web bundle {field} does not match evidence")
    require(evidence.get("productIntent", {}).get("status") == "approved", "upstream web bundle product intent is not approved")
    for category in ("capabilityDenial", "networkDestinations", "visual", "existingProfileMigration"):
        require(evidence.get("evidence", {}).get(category, {}).get("status") == "passed", f"upstream {category} evidence has not passed")
    return {
        "schemaVersion": SCHEMA_VERSION,
        "evidenceId": evidence_id,
        **{field: selected[field] for field in ("tag", "url", "sha256")},
        "signature": candidate["signature"],
        "provenance": candidate["provenance"],
    }


def preflight(args: argparse.Namespace) -> None:
    root = Path(args.root).resolve()
    policy = get_policy(root, args.policy)
    version = get_release_version(root)
    if args.ref:
        require(parse_tag(args.ref) == version, "tag version does not match apps/desktop/package.json")
    commit = args.commit or run(["git", "rev-parse", "HEAD"], cwd=root).stdout.strip()
    validate_clean_tracked_tree(root, commit)
    validate_tracked_source(root, policy, commit)
    validate_notices(root, policy, version)
    secret_scan = validate_secret_report(root, policy, commit, Path(args.secret_report).resolve())
    payload = {
        "version": version,
        "commit": commit,
        "sourceUrl": source_url(policy, version),
        "credentialScanResult": secret_scan["result"],
    }
    if args.release:
        selected = get_selected_bundle(root)
        payload["webBundle"] = {
            "tag": selected["tag"],
            "url": selected["url"],
            "sha256": selected["sha256"],
        }
    # This output contains only public immutable artifact identity, never credentials.
    # codeql[py/clear-text-logging-sensitive-data]
    print(json.dumps(payload, sort_keys=True))


def verify_integrity(path: Path, expected: str, algorithm: str) -> str:
    if algorithm == "sha256":
        actual = sha256(path)
        encoded = actual
    elif algorithm == "sha512":
        parsed = expected.removeprefix("sha512-")
        expected_bytes = base64.b64decode(parsed, validate=True)
        digest = hashlib.sha512()
        with path.open("rb") as source:
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(chunk)
        actual_bytes = digest.digest()
        require(actual_bytes == expected_bytes, f"{path} does not match its pinned SHA-512 integrity")
        encoded = "sha512-" + base64.b64encode(actual_bytes).decode()
    else:
        raise ComplianceError(f"unsupported integrity algorithm: {algorithm}")
    if algorithm == "sha256":
        require(encoded.lower() == expected.lower(), f"{path} does not match its expected SHA-256")
    return encoded


def build_deterministic_source_archive(
    archive_path: Path,
    members: list[tuple[str, bytes, int]],
) -> None:
    archive_path.parent.mkdir(parents=True, exist_ok=True)
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.PAX_FORMAT) as tar:
        for name, content, mode in sorted(members, key=lambda member: member[0]):
            info = tarfile.TarInfo(name)
            info.size = len(content)
            info.mode = mode
            info.mtime = 0
            info.uid = 0
            info.gid = 0
            info.uname = ""
            info.gname = ""
            tar.addfile(info, io.BytesIO(content))
    with archive_path.open("wb") as raw_output:
        with gzip.GzipFile(fileobj=raw_output, mode="wb", filename="", mtime=0) as compressed:
            compressed.write(raw.getvalue())


def archive(args: argparse.Namespace) -> None:
    root = Path(args.root).resolve()
    policy = get_policy(root, args.policy)
    version = get_release_version(root)
    if args.ref:
        require(parse_tag(args.ref) == version, "tag version does not match apps/desktop/package.json")
    commit = args.commit or run(["git", "rev-parse", "HEAD"], cwd=root).stdout.strip()
    validate_clean_tracked_tree(root, commit)
    paths = validate_tracked_source(root, policy, commit)
    validate_notices(root, policy, version)
    secret_scan = validate_secret_report(root, policy, commit, Path(args.secret_report).resolve())
    selected = get_selected_bundle(root)
    require(args.upstream_commit == selected["provenance"]["commitSha"], "upstream source commit does not match approved bundle provenance")

    upstream_archive = Path(args.upstream_archive).resolve()
    seshat_archive = Path(args.seshat_archive).resolve()
    require(upstream_archive.is_file(), "upstream source archive is missing")
    require(seshat_archive.is_file(), "matrix-seshat source archive is missing")
    seshat_policy = policy["nativeSources"]["matrix-seshat"]
    package = load_json(root / "apps/desktop/package.json")
    seshat_version = package["hakDependencies"]["matrix-seshat"]
    require(seshat_version == "5.0.0", "compliance policy has not pinned the active matrix-seshat version")
    verify_integrity(seshat_archive, seshat_policy["integrity"], "sha512")

    repository_tar = run_bytes(
        ["git", "-c", "core.autocrlf=false", "archive", "--format=tar", "--prefix=repository/", commit],
        cwd=root,
    )
    prefix = f"seventwos-desktop-{version}"
    manifest = {
        "schemaVersion": SCHEMA_VERSION,
        "format": "seventwos-corresponding-source-v1",
        "version": version,
        "repository": {
            "url": package.get("repository", {}).get("url"),
            "commit": commit,
            "archive": "repository.tar",
            "sha256": sha256_bytes(repository_tar),
            "trackedFiles": len(paths),
        },
        "webBundle": {
            "tag": selected["tag"],
            "url": selected["url"],
            "sha256": selected["sha256"],
            "sourceCommit": args.upstream_commit,
            "sourceArchive": "upstream/element-web.tar.gz",
            "sourceSha256": sha256(upstream_archive),
            "signature": selected["signature"],
            "provenance": selected["provenance"],
        },
        "native": {
            "package": seshat_policy["package"],
            "version": seshat_version,
            "sourceArchive": "native/matrix-seshat.tgz",
            "sha512": seshat_policy["integrity"],
            "sha256": sha256(seshat_archive),
            "tarballUrl": seshat_policy["tarballUrl"],
        },
        "sourceUrl": source_url(policy, version),
        "noticeFiles": policy["packagedNotices"],
        "credentialScan": secret_scan,
        "determinism": {
            "tarMetadata": "uid=gid=0, mtime=0, sorted paths",
            "gzip": "mtime=0, filename omitted",
        },
    }
    members = [
        (f"{prefix}/repository.tar", repository_tar, 0o644),
        (f"{prefix}/upstream/element-web.tar.gz", upstream_archive.read_bytes(), 0o644),
        (f"{prefix}/native/matrix-seshat.tgz", seshat_archive.read_bytes(), 0o644),
        (f"{prefix}/generation-manifest.json", canonical_json(manifest), 0o644),
        (f"{prefix}/SOURCE_OFFER.md", (root / "SOURCE_OFFER.md").read_bytes(), 0o644),
        (f"{prefix}/NOTICE", (root / "NOTICE").read_bytes(), 0o644),
        (f"{prefix}/THIRD_PARTY_NOTICES.md", (root / "THIRD_PARTY_NOTICES.md").read_bytes(), 0o644),
    ]
    build_deterministic_source_archive(Path(args.output).resolve(), members)


def locate_packaged_resources(dist: Path, platform: str, architecture: str) -> list[Path]:
    if platform == "windows":
        directory = "win-unpacked" if architecture == "x64" else "win-arm64-unpacked"
        candidates = [dist / directory / "resources"]
        candidates.extend(dist.glob(f"win-{architecture}*/resources"))
    elif platform == "linux":
        expected = "linux-arm64-unpacked" if architecture == "arm64" else "linux-unpacked"
        candidates = [dist / expected / "resources", *dist.glob("linux*-unpacked/resources")]
    elif platform == "macos":
        candidates = list(dist.glob("mac-*/**/*.app/Contents/Resources"))
    else:
        raise ComplianceError(f"unsupported platform: {platform}")
    return sorted({candidate for candidate in candidates if candidate.is_dir()})


def extract_asar_package(asar_path: Path, root: Path) -> dict[str, Any]:
    executable = "pnpm.cmd" if os.name == "nt" else "pnpm"
    result = run([executable, "exec", "asar", "extract-file", str(asar_path), "package.json"], cwd=root / "apps/desktop")
    try:
        package = json.loads(result.stdout)
    except json.JSONDecodeError as error:
        raise ComplianceError(f"could not read package.json from {asar_path}") from error
    require(isinstance(package, dict), f"app.asar package metadata is invalid: {asar_path}")
    return package


def artifact_suffix(path: Path) -> str | None:
    lower = path.name.lower()
    for suffix in (".tar.gz", ".blockmap", ".nupkg", ".dmg", ".zip", ".deb", ".msi", ".exe", ".yml"):
        if lower.endswith(suffix):
            return suffix
    if path.name == "RELEASES":
        return "RELEASES"
    return None


def platform_record(args: argparse.Namespace) -> None:
    root = Path(args.root).resolve()
    dist = Path(args.dist).resolve()
    policy = get_policy(root, args.policy)
    version = get_release_version(root)
    expected_url = source_url(policy, version)
    resource_dirs = locate_packaged_resources(dist, args.platform, args.architecture)
    require(resource_dirs, f"no unpacked {args.platform}/{args.architecture} resources were found")

    notice_hashes: dict[str, str] | None = None
    app_versions: set[str] = set()
    for resources in resource_dirs:
        current: dict[str, str] = {}
        for notice in policy["packagedNotices"]:
            target = resources / Path(notice).name
            require(target.is_file(), f"packaged notice missing from {resources}: {Path(notice).name}")
            current[Path(notice).name] = sha256(target)
        require((resources / "SOURCE_OFFER.md").read_text(encoding="utf-8").find(expected_url) >= 0, f"packaged source URL mismatch in {resources}")
        if notice_hashes is None:
            notice_hashes = current
        else:
            require(current == notice_hashes, "packaged notice contents differ between unpacked outputs")
        app_asar = resources / "app.asar"
        require(app_asar.is_file(), f"app.asar missing from {resources}")
        package = extract_asar_package(app_asar, root)
        app_versions.add(str(package.get("version")))
    require(app_versions == {version}, f"packaged app version mismatch: expected {version}, got {sorted(app_versions)}")

    artifacts: list[dict[str, Any]] = []
    for path in sorted(dist.rglob("*")):
        if path.is_file() and artifact_suffix(path):
            if "-unpacked" in path.as_posix() or "/mac-" in path.as_posix():
                continue
            artifacts.append({
                "path": path.relative_to(dist).as_posix(),
                "sha256": sha256(path),
                "bytes": path.stat().st_size,
            })
    require(artifacts, f"no installable artifacts found for {args.platform}/{args.architecture}")
    platform_policy = next(
        (
            item
            for item in policy["platforms"]
            if item["platform"] == args.platform and item["architecture"] == args.architecture
        ),
        None,
    )
    require(platform_policy is not None, "platform is not in release policy")
    for required_suffix in platform_policy["requiredSuffixes"]:
        require(any(item["path"].lower().endswith(required_suffix) for item in artifacts), f"platform record is missing required {required_suffix} artifact")

    record = {
        "schemaVersion": SCHEMA_VERSION,
        "platform": args.platform,
        "architecture": args.architecture,
        "version": version,
        "sourceUrl": expected_url,
        "packagedNotices": notice_hashes,
        "artifacts": artifacts,
    }
    output = Path(args.output).resolve()
    output.write_bytes(canonical_json(record))


def read_tar_member(archive: tarfile.TarFile, name: str) -> bytes:
    matches = [member for member in archive.getmembers() if member.name == name]
    require(len(matches) == 1, f"source archive must contain exactly one {name}")
    require(matches[0].isfile(), f"source archive member is not a regular file: {name}")
    extracted = archive.extractfile(matches[0])
    require(extracted is not None, f"could not read source archive member: {name}")
    return extracted.read()


def validate_source_archive(source_archive: Path, root: Path, policy: dict[str, Any], commit: str) -> dict[str, Any]:
    version = get_release_version(root)
    prefix = f"seventwos-desktop-{version}"
    with tarfile.open(source_archive, mode="r:gz") as archive:
        for member in archive.getmembers():
            member_path = PurePosixPath(member.name)
            require(not member_path.is_absolute() and ".." not in member_path.parts, "unsafe path in source archive")
            require(member.isfile(), f"source archive contains a non-file member: {member.name}")
        try:
            manifest = json.loads(read_tar_member(archive, f"{prefix}/generation-manifest.json"))
        except (UnicodeError, json.JSONDecodeError) as error:
            raise ComplianceError(f"source generation manifest is invalid JSON: {error}") from error
        require(isinstance(manifest, dict), "source generation manifest must be an object")
        require(manifest.get("schemaVersion") == SCHEMA_VERSION, "source generation manifest schema is unsupported")
        require(manifest.get("version") == version, "source generation manifest version mismatch")
        require(manifest.get("sourceUrl") == source_url(policy, version), "source generation manifest URL mismatch")
        repository_record = manifest.get("repository")
        web_record = manifest.get("webBundle")
        native_record = manifest.get("native")
        require(isinstance(repository_record, dict), "source generation manifest repository record is missing")
        require(isinstance(web_record, dict), "source generation manifest web bundle record is missing")
        require(isinstance(native_record, dict), "source generation manifest native record is missing")
        require(repository_record.get("commit") == commit, "source generation manifest commit mismatch")

        repository_tar = read_tar_member(archive, f"{prefix}/repository.tar")
        require(sha256_bytes(repository_tar) == repository_record.get("sha256"), "nested repository source hash mismatch")
        exact_repository_tar = run_bytes(
            ["git", "-c", "core.autocrlf=false", "archive", "--format=tar", "--prefix=repository/", commit],
            cwd=root,
        )
        require(repository_tar == exact_repository_tar, "nested repository.tar does not match the exact tagged tree")
        with tarfile.open(fileobj=io.BytesIO(repository_tar), mode="r:") as repository:
            repository_paths = {member.name for member in repository.getmembers()}
        for required in policy["repository"]["requiredPaths"]:
            prefix_path = f"repository/{required.rstrip('/')}"
            require(
                any(path == prefix_path or path.startswith(prefix_path + "/") for path in repository_paths),
                f"nested repository source is missing required path: {required}",
            )

        upstream = read_tar_member(archive, f"{prefix}/upstream/element-web.tar.gz")
        require(sha256_bytes(upstream) == web_record.get("sourceSha256"), "Element Web source hash mismatch")
        seshat = read_tar_member(archive, f"{prefix}/native/matrix-seshat.tgz")
        require(sha256_bytes(seshat) == native_record.get("sha256"), "matrix-seshat source hash mismatch")
        require(
            "sha512-" + base64.b64encode(hashlib.sha512(seshat).digest()).decode() == native_record.get("sha512"),
            "matrix-seshat SHA-512 mismatch",
        )
        for relative in ("SOURCE_OFFER.md", "NOTICE", "THIRD_PARTY_NOTICES.md"):
            require(
                read_tar_member(archive, f"{prefix}/{relative}") == (root / relative).read_bytes(),
                f"top-level source notice differs from release source: {relative}",
            )
        return manifest


def validate_platform_record(record_path: Path, root: Path, policy: dict[str, Any], version: str) -> dict[str, Any]:
    record = load_json(record_path)
    require(record.get("schemaVersion") == SCHEMA_VERSION, f"{record_path}: unsupported schema")
    expected = next(
        (
            item
            for item in policy["platforms"]
            if item["platform"] == record.get("platform") and item["architecture"] == record.get("architecture")
        ),
        None,
    )
    require(expected is not None, f"{record_path}: platform is not in compliance policy")
    require(record.get("version") == version, f"{record_path}: version mismatch")
    require(record.get("sourceUrl") == source_url(policy, version), f"{record_path}: source URL mismatch")
    packaged_notices = record.get("packagedNotices")
    require(isinstance(packaged_notices, dict), f"{record_path}: packaged notice hashes are missing")
    expected_notice_names = {Path(name).name for name in policy["packagedNotices"]}
    require(set(packaged_notices) == expected_notice_names, f"{record_path}: packaged notice set is incomplete")
    for relative in policy["packagedNotices"]:
        notice_name = Path(relative).name
        require(
            packaged_notices[notice_name] == sha256(root / relative),
            f"{record_path}: packaged notice differs from the release source: {notice_name}",
        )
    artifacts = record.get("artifacts")
    require(isinstance(artifacts, list) and artifacts, f"{record_path}: no installer artifacts recorded")
    for item in artifacts:
        require(isinstance(item, dict), f"{record_path}: invalid artifact entry")
        relative = item.get("path")
        digest = item.get("sha256")
        require(isinstance(relative, str) and isinstance(digest, str), f"{record_path}: incomplete artifact entry")
        relative_path = Path(relative)
        require(not relative_path.is_absolute() and ".." not in relative_path.parts, f"{record_path}: unsafe artifact path")
        artifact_path = record_path.parent / relative
        require(artifact_path.is_file(), f"{record_path}: installer missing: {relative}")
        require(sha256(artifact_path) == digest, f"{record_path}: installer hash mismatch: {relative}")
    for suffix in expected["requiredSuffixes"]:
        require(any(str(item["path"]).lower().endswith(suffix) for item in artifacts), f"{record_path}: missing {suffix} artifact")
    return record


def final_manifest(args: argparse.Namespace) -> None:
    root = Path(args.root).resolve()
    policy = get_policy(root, args.policy)
    version = get_release_version(root)
    source_archive = Path(args.source_archive).resolve()
    require(source_archive.is_file(), "corresponding source archive is missing")
    commit = run(["git", "rev-parse", "HEAD"], cwd=root).stdout.strip()
    secret_scan = validate_secret_report(root, policy, commit, Path(args.secret_report).resolve())
    generation = validate_source_archive(source_archive, root, policy, commit)
    require(generation.get("credentialScan") == secret_scan, "source archive secret-scan evidence mismatch")
    require(generation.get("version") == version, "source archive version mismatch")
    require(generation.get("sourceUrl") == source_url(policy, version), "source archive URL mismatch")

    artifact_root = Path(args.artifacts).resolve()
    platform_records = sorted(artifact_root.rglob("release-platform-*.json"))
    require(platform_records, "no platform records were supplied")
    records = [validate_platform_record(path, root, policy, version) for path in platform_records]
    actual_platforms = {(item["platform"], item["architecture"]) for item in records}
    expected_platforms = {(item["platform"], item["architecture"]) for item in policy["platforms"]}
    require(actual_platforms == expected_platforms and len(records) == len(expected_platforms), "platform records are missing or duplicated")

    artifacts: list[dict[str, Any]] = []
    normalized_records: list[dict[str, Any]] = []
    seen_paths: set[str] = set()
    for record_path, record in zip(platform_records, records):
        normalized_artifacts: list[dict[str, Any]] = []
        for item in record["artifacts"]:
            path = (record_path.parent / item["path"]).resolve()
            relative = path.relative_to(artifact_root).as_posix()
            require(relative not in seen_paths, f"installer is referenced by multiple platform records: {relative}")
            seen_paths.add(relative)
            normalized = {**item, "path": relative}
            artifacts.append(normalized)
            normalized_artifacts.append(normalized)
        normalized_records.append({**record, "artifacts": normalized_artifacts})
    require(artifacts, "release artifacts directory contains no binaries")
    selected = get_selected_bundle(root)
    source_generation_bytes = canonical_json(generation)
    signature = selected["signature"]
    release = {
        "schemaVersion": SCHEMA_VERSION,
        "authentication": "unsigned integrity manifest",
        "version": version,
        "repository": {
            "commit": commit,
            "sourceArchive": {
                "url": source_url(policy, version),
                "sha256": sha256(source_archive),
                "bytes": source_archive.stat().st_size,
            },
        },
        "webBundle": {
            "tag": selected["tag"],
            "url": selected["url"],
            "sha256": selected["sha256"],
            "sourceCommit": generation["webBundle"]["sourceCommit"],
            "verification": {
                "detachedArtifactUrl": signature["url"],
                "detachedArtifactDigest": signature["sha256"],
                "trustedKeyUrl": signature["keyUrl"],
                "trustedKeyDigest": signature["keySha256"],
                "status": signature["status"],
            },
            "annotatedTag": selected["provenance"]["annotatedTagSha"],
        },
        "sourceGeneration": {
            "format": generation["format"],
            "sha256": sha256_bytes(source_generation_bytes),
        },
        "credentialScan": secret_scan,
        "platforms": normalized_records,
        "artifacts": artifacts,
    }
    require(selected["provenance"]["commitSha"] == generation["webBundle"]["sourceCommit"], "source archive upstream commit no longer matches approved selection")

    manifest_output = Path(args.output).resolve()
    # Public hashes, URLs, and verification metadata are the purpose of this integrity manifest.
    # codeql[py/clear-text-storage-sensitive-data]
    manifest_output.write_bytes(canonical_json(release))
    checksums = [
        f"{item['sha256']}  {item['path']}"
        for item in artifacts
    ]
    checksums.append(f"{sha256(source_archive)}  source.tar.gz")
    Path(args.checksums).resolve().write_text("\n".join(sorted(checksums)) + "\n", encoding="utf-8")


class NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> None:
        raise ComplianceError(f"publication URL redirected ({code}) to {newurl}")


def fetch_publication(url: str, expected_base_url: str, limit: int | None = None) -> bytes:
    parsed = urllib.parse.urlparse(url)
    base = urllib.parse.urlparse(expected_base_url)
    require(parsed.scheme == "https", "publication URL must use HTTPS")
    require(parsed.scheme == base.scheme and parsed.netloc == base.netloc, "publication URL left the immutable host")
    opener = urllib.request.build_opener(NoRedirectHandler)
    try:
        with opener.open(url, timeout=60) as response:
            require(response.geturl() == url, "publication URL changed during retrieval")
            content = response.read(limit + 1) if limit is not None else response.read()
            require(limit is None or len(content) <= limit, f"publication response exceeded {limit} bytes: {url}")
            return content
    except (urllib.error.URLError, OSError) as error:
        raise ComplianceError(f"failed to retrieve publication artifact: {url}: {error}") from error


def publication_sha256(url: str, expected_base_url: str) -> str:
    parsed = urllib.parse.urlparse(url)
    base = urllib.parse.urlparse(expected_base_url)
    require(parsed.scheme == "https" and parsed.netloc == base.netloc, "publication URL left the immutable host")
    opener = urllib.request.build_opener(NoRedirectHandler)
    digest = hashlib.sha256()
    try:
        with opener.open(url, timeout=60) as response:
            require(response.geturl() == url, "publication URL changed during retrieval")
            for chunk in iter(lambda: response.read(1024 * 1024), b""):
                digest.update(chunk)
    except (urllib.error.URLError, OSError) as error:
        raise ComplianceError(f"failed to retrieve publication artifact: {url}: {error}") from error
    return digest.hexdigest()


def parse_checksums(content: bytes) -> dict[str, str]:
    checksums: dict[str, str] = {}
    for number, line in enumerate(content.decode("utf-8").splitlines(), start=1):
        match = re.fullmatch(r"([0-9a-f]{64})  (.+)", line)
        require(match is not None, f"invalid SHA256SUMS line {number}")
        relative = match.group(2)
        path = PurePosixPath(relative)
        require(not path.is_absolute() and ".." not in path.parts and str(path) == relative, f"unsafe checksum path: {relative}")
        require(relative not in checksums, f"duplicate checksum path: {relative}")
        checksums[relative] = match.group(1)
    require(checksums, "published SHA256SUMS is empty")
    return checksums


def verify_publication(args: argparse.Namespace) -> None:
    root = Path(args.root).resolve()
    policy = get_policy(root, args.policy)
    version = parse_tag(args.ref)
    require(version == get_release_version(root), "publication tag does not match package version")
    commit = run(["git", "rev-parse", "HEAD"], cwd=root).stdout.strip()
    base_url = f"{policy['sourceBaseUrl']}/v{version}"
    manifest_bytes = fetch_publication(f"{base_url}/release-manifest.json", base_url, limit=16 * 1024 * 1024)
    checksum_bytes = fetch_publication(f"{base_url}/SHA256SUMS", base_url, limit=1024 * 1024)
    try:
        manifest = json.loads(manifest_bytes)
    except (UnicodeError, json.JSONDecodeError) as error:
        raise ComplianceError(f"published release manifest is invalid JSON: {error}") from error
    checksums = parse_checksums(checksum_bytes)
    require(isinstance(manifest, dict), "published release manifest is not an object")
    require(manifest.get("schemaVersion") == SCHEMA_VERSION, "published release manifest schema is unsupported")
    require(manifest.get("version") == version, "published release manifest version mismatch")
    require(manifest.get("repository", {}).get("commit") == commit, "published release commit does not match the tag checkout")
    scanner = policy["secretScanner"]
    published_secret_scan = manifest.get("credentialScan", {})
    require(published_secret_scan.get("result") == "clean", "published release did not pass secret scanning")
    require(published_secret_scan.get("scanner") == scanner["name"], "published secret scanner differs from policy")
    require(published_secret_scan.get("version") == scanner["version"], "published secret scanner version differs from policy")
    require(published_secret_scan.get("commit") == commit, "published secret-scan commit differs from the tag checkout")
    expected_source = source_url(policy, version)
    source = manifest.get("repository", {}).get("sourceArchive", {})
    require(source.get("url") == expected_source, "published source URL does not match the release version")
    require(checksums.get("source.tar.gz") == source.get("sha256"), "published source checksum is not bound by the manifest")
    selected = get_selected_bundle(root)
    published_bundle = manifest.get("webBundle", {})
    for field in ("tag", "url", "sha256"):
        require(published_bundle.get(field) == selected[field], f"published web bundle {field} differs from approved selection")
    platform_records = manifest.get("platforms")
    require(isinstance(platform_records, list), "published platform records are missing")
    expected_platforms = {(item["platform"], item["architecture"]) for item in policy["platforms"]}
    actual_platforms = {(item.get("platform"), item.get("architecture")) for item in platform_records}
    require(actual_platforms == expected_platforms, "published platform coverage differs from policy")
    require(all(item.get("sourceUrl") == expected_source for item in platform_records), "published platform source URLs differ")

    manifest_artifacts = manifest.get("artifacts")
    require(isinstance(manifest_artifacts, list) and manifest_artifacts, "published installer artifact list is empty")
    manifest_paths = {item.get("path"): item.get("sha256") for item in manifest_artifacts if isinstance(item, dict)}
    require(set(manifest_paths) == set(checksums) - {"source.tar.gz"}, "published checksums do not exactly match manifest artifacts")
    for record in platform_records:
        record_artifacts = record.get("artifacts", ())
        require(record_artifacts, "published platform record has no installer artifacts")
        for item in record_artifacts:
            require(
                manifest_paths.get(item.get("path")) == item.get("sha256"),
                f"published platform artifact binding mismatch: {item.get('path')}",
            )
    for relative, expected_hash in checksums.items():
        quoted = urllib.parse.quote(relative, safe="/")
        actual_hash = publication_sha256(f"{base_url}/{quoted}", base_url)
        require(actual_hash == expected_hash, f"published artifact hash mismatch: {relative}")
        if relative != "source.tar.gz":
            require(manifest_paths.get(relative) == expected_hash, f"published manifest hash mismatch: {relative}")
        if relative == "source.tar.gz":
            with tempfile.NamedTemporaryFile(suffix=".tar.gz", delete=False) as temporary:
                temporary.write(fetch_publication(f"{base_url}/{quoted}", base_url))
                temporary.flush()
                temporary_path = Path(temporary.name)
            try:
                published_generation = validate_source_archive(temporary_path, root, policy, commit)
                require(
                    sha256_bytes(canonical_json(published_generation))
                    == manifest.get("sourceGeneration", {}).get("sha256"),
                    "published source generation manifest hash differs from release manifest",
                )
                require(
                    published_generation.get("credentialScan") == published_secret_scan,
                    "published manifest and source credential-scan records differ",
                )
            finally:
                temporary_path.unlink(missing_ok=True)
    print(json.dumps({"verifiedVersion": version, "baseUrl": base_url, "artifacts": len(checksums)}, sort_keys=True))


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description=__doc__)
    result.add_argument("--root", default=str(Path(__file__).resolve().parents[2]))
    result.add_argument("--policy")
    commands = result.add_subparsers(dest="command", required=True)

    pre = commands.add_parser("preflight")
    pre.add_argument("--ref")
    pre.add_argument("--commit")
    pre.add_argument("--release", action="store_true")
    pre.add_argument("--secret-report", required=True)
    pre.set_defaults(handler=preflight)

    arc = commands.add_parser("archive")
    arc.add_argument("--ref")
    arc.add_argument("--commit")
    arc.add_argument("--upstream-archive", required=True)
    arc.add_argument("--upstream-commit", required=True)
    arc.add_argument("--seshat-archive", required=True)
    arc.add_argument("--output", required=True)
    arc.add_argument("--secret-report", required=True)
    arc.set_defaults(handler=archive)

    platform = commands.add_parser("platform-record")
    platform.add_argument("--platform", required=True, choices=("windows", "macos", "linux"))
    platform.add_argument("--architecture", required=True)
    platform.add_argument("--dist", required=True)
    platform.add_argument("--output", required=True)
    platform.set_defaults(handler=platform_record)

    final = commands.add_parser("manifest")
    final.add_argument("--artifacts", required=True)
    final.add_argument("--source-archive", required=True)
    final.add_argument("--output", required=True)
    final.add_argument("--checksums", required=True)
    final.add_argument("--secret-report", required=True)
    final.set_defaults(handler=final_manifest)
    published = commands.add_parser("verify-publication")
    published.add_argument("--ref", required=True)
    published.set_defaults(handler=verify_publication)
    seal = commands.add_parser("seal-secret-report")
    seal.add_argument("--raw-report", required=True)
    seal.add_argument("--output", required=True)
    seal.set_defaults(handler=seal_secret_report)
    return result


def main() -> int:
    try:
        arguments = parser().parse_args()
        arguments.handler(arguments)
        return 0
    except ComplianceError as error:
        print(f"release compliance failed: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
