#!/usr/bin/env python3
"""Build and verify a reproducible AGPL corresponding-source archive."""

from __future__ import annotations

import argparse
import base64
import gzip
import hashlib
import io
import json
import subprocess
import tarfile
from pathlib import Path, PurePosixPath
from typing import Any


class ArchiveError(Exception):
    pass


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ArchiveError(message)


def load_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise ArchiveError(f"{path}: {error}") from error


def canonical(value: Any) -> bytes:
    return (json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True) + "\n").encode()


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def git(root: Path, *arguments: str) -> bytes:
    try:
        return subprocess.check_output(["git", "-C", str(root), *arguments])
    except subprocess.CalledProcessError as error:
        raise ArchiveError(f"git {' '.join(arguments)} failed") from error


def git_blob(root: Path, commit: str, relative: str) -> bytes:
    return git(root, "show", f"{commit}:{relative}")


def load_json_blob(root: Path, commit: str, relative: str) -> Any:
    try:
        return json.loads(git_blob(root, commit, relative))
    except (UnicodeError, json.JSONDecodeError) as error:
        raise ArchiveError(f"{commit}:{relative}: {error}") from error


def repository_paths(root: Path, commit: str) -> list[str]:
    result = git(root, "ls-tree", "-r", "--name-only", commit).decode("utf-8")
    return sorted(path for path in result.splitlines() if path)


def require_clean_tree(root: Path, commit: str) -> None:
    status = git(root, "status", "--short", "--untracked-files=no").decode("utf-8")
    require(not status.strip(), "tracked working tree and index must be clean")
    head = git(root, "rev-parse", "HEAD").decode().strip()
    require(head == commit, "release commit is not HEAD")


def release_version(root: Path, commit: str) -> str:
    package = load_json_blob(root, commit, "apps/desktop/package.json")
    version = package.get("version")
    require(isinstance(version, str) and version.count(".") == 2, "desktop package version must be X.Y.Z")
    return version


def source_url(policy: dict[str, Any], version: str) -> str:
    return f"{policy['sourceBaseUrl']}/v{version}/source.tar.gz"


def validate_policy(root: Path, policy_path: Path, commit: str) -> dict[str, Any]:
    if policy_path.is_relative_to(root):
        policy = load_json_blob(root, commit, policy_path.relative_to(root).as_posix())
    else:
        policy = load_json(policy_path)
    require(isinstance(policy, dict) and policy.get("schemaVersion") == 1, "unsupported release compliance policy")
    require(isinstance(policy.get("sourceBaseUrl"), str) and policy["sourceBaseUrl"].startswith("https://"), "source base URL must be HTTPS")
    return policy


def validate_repository(root: Path, policy: dict[str, Any], commit: str) -> list[str]:
    paths = repository_paths(root, commit)
    for required in policy.get("requiredPaths", ()):
        require(any(path == required or path.startswith(f"{required}/") for path in paths), f"missing required source path: {required}")
    for notice in policy.get("notices", ()):
        require(notice in paths, f"missing required notice: {notice}")
    version = release_version(root, commit)
    expected_url = source_url(policy, version)
    offer = git_blob(root, commit, "SOURCE_OFFER.md").decode("utf-8")
    require(expected_url in offer, f"SOURCE_OFFER.md must contain {expected_url}")
    require(f"Seventwos Workspace for Desktop {version}" in offer, "SOURCE_OFFER.md version mismatch")
    require("Element" in git_blob(root, commit, "NOTICE").decode("utf-8"), "NOTICE must preserve upstream attribution")
    require(
        "Element" in git_blob(root, commit, "THIRD_PARTY_NOTICES.md").decode("utf-8"),
        "third-party notices must preserve upstream attribution",
    )
    return paths


def validate_artifact_manifest(
    root: Path,
    commit: str,
    evidence_id: str,
    manifest_relative: str,
    expected_sha256: str,
) -> None:
    committed_manifest = git_blob(root, commit, manifest_relative)
    require(sha256_bytes(committed_manifest) == expected_sha256, "approved evidence artifact manifest hash mismatch")
    artifact_manifest = json.loads(committed_manifest)
    require(artifact_manifest.get("evidenceId") == evidence_id, "artifact manifest evidence ID mismatch")
    artifacts = artifact_manifest.get("artifacts")
    require(isinstance(artifacts, list) and artifacts, "approved evidence artifact manifest is empty")
    for artifact in artifacts:
        require(isinstance(artifact, dict), "approved evidence artifact entry is invalid")
        relative = artifact.get("path")
        digest = artifact.get("sha256")
        require(isinstance(relative, str) and isinstance(digest, str), "approved evidence artifact entry is incomplete")
        relative_path = PurePosixPath(relative)
        artifact = git_blob(root, commit, relative)
        require(
            not relative_path.is_absolute()
            and ".." not in relative_path.parts
            and bool(artifact),
            f"approved evidence artifact is missing or unsafe: {relative}",
        )
        require(sha256_bytes(artifact) == digest, f"approved evidence artifact hash mismatch: {relative}")


def validate_evidence_commit(
    root: Path,
    current_commit: str,
    approval: dict[str, Any],
    evidence_id: str,
    evidence_relative: str,
) -> None:
    evidence_commit = approval.get("evidenceCommit")
    require(
        isinstance(evidence_commit, str) and len(evidence_commit) == 40,
        "approved evidence commit is not an immutable SHA",
    )
    try:
        committed_evidence = git(root, "show", f"{evidence_commit}:{evidence_relative}")
        committed_ledger = git(root, "show", f"{evidence_commit}:.seventwos/upstream-ledger.jsonl")
    except ArchiveError as error:
        raise ArchiveError("approved evidence commit is unavailable in the repository") from error
    current_evidence = git_blob(root, current_commit, evidence_relative)
    require(committed_evidence == current_evidence, "approved evidence file differs from its evidence commit")
    bindings = []
    for line in committed_ledger.decode("utf-8").splitlines():
        entry = json.loads(line)
        if entry.get("evidenceId") == evidence_id and entry.get("event") == "evidence-integrity-reconciled":
            bindings.append(entry)
    require(len(bindings) == 1, "approved evidence must have one reconciled ledger binding")
    binding = bindings[0]
    require(sha256_bytes(current_evidence) == binding.get("evidenceSha256"), "approved evidence ledger hash mismatch")
    artifact_manifest_relative = binding.get("artifactManifestPath")
    require(isinstance(artifact_manifest_relative, str), "approved evidence ledger is missing its artifact manifest")
    require(
        git(root, "show", f"{evidence_commit}:{artifact_manifest_relative}")
        == git_blob(root, current_commit, artifact_manifest_relative),
        "approved artifact manifest differs from its evidence commit",
    )
    validate_artifact_manifest(
        root,
        current_commit,
        evidence_id,
        artifact_manifest_relative,
        binding.get("artifactManifestSha256", ""),
    )


def validate_scan_status(root: Path, policy: dict[str, Any], commit: str, status_path: Path | None) -> dict[str, Any]:
    require(status_path is not None, "clean scanner status is required")
    status = load_json(status_path)
    scanner = policy["secretScanner"]
    baseline_content = git_blob(root, commit, scanner["baseline"])
    require(isinstance(status, dict) and status.get("schemaVersion") == 1, "unsupported scanner status")
    require(status.get("result") == "clean", "secret scanner did not report a clean release tree")
    require(status.get("commit") == commit, "secret scanner status commit mismatch")
    require(status.get("scanner") == scanner["name"], "secret scanner mismatch")
    require(status.get("version") == scanner["version"], "secret scanner version mismatch")
    require(status.get("baseline") == scanner["baseline"], "secret scanner baseline mismatch")
    require(
        status.get("baselineDigest") == sha256_bytes(baseline_content),
        "secret scanner baseline hash mismatch",
    )
    return {
        "scanner": scanner["name"],
        "version": scanner["version"],
        "commit": commit,
        "baseline": scanner["baseline"],
        "baselineDigest": sha256_bytes(baseline_content),
        "result": "clean",
    }


def write_scan_status(output: Path, root: Path, policy: dict[str, Any], commit: str) -> None:
    scanner = policy["secretScanner"]
    baseline_content = git_blob(root, commit, scanner["baseline"])
    output.write_bytes(
        canonical(
            {
                "schemaVersion": 1,
                "commit": commit,
                "scanner": scanner["name"],
                "version": scanner["version"],
                "baseline": scanner["baseline"],
                "baselineDigest": sha256_bytes(baseline_content),
                "result": "clean",
            }
        )
    )


def selected_bundle(root: Path, policy: dict[str, Any], commit: str) -> tuple[dict[str, Any], dict[str, Any], str]:
    state = load_json_blob(root, commit, ".seventwos/upstream-state.json")
    selected = state.get("selectedBundle")
    approval = policy.get("approvedUpstream")
    require(isinstance(approval, dict), "TCP release selection approval is missing")
    require(approval.get("status") == "approved-for-selection-only", "TCP release selection is not approved")
    if isinstance(selected, dict):
        require(state.get("humanReview", {}).get("status") == "approved", "Al selected bundle requires approved human review")
    else:
        candidate = state.get("candidateBundleEvidence")
        require(isinstance(candidate, dict), "Al candidate bundle evidence is missing")
        require(candidate.get("evidenceId") == approval.get("evidenceId"), "Al candidate evidence does not match approved selection")
        selected = {
            "evidenceId": candidate["evidenceId"],
            "tag": candidate["tag"],
            "url": candidate["url"],
            "sha256": candidate["sha256"],
        }
    evidence_id = selected.get("evidenceId")
    require(evidence_id == approval.get("evidenceId"), "selected bundle evidence ID differs from TCP approval")
    require(selected.get("tag") == approval.get("tag"), "selected bundle tag differs from TCP approval")
    require(selected.get("url") == approval.get("url"), "selected bundle URL differs from TCP approval")
    require(selected.get("sha256") == approval.get("sha256"), "selected bundle digest differs from TCP approval")
    evidence_relative = f".seventwos/evidence/{evidence_id}.json"
    evidence = load_json_blob(root, commit, evidence_relative)
    require(evidence.get("evidenceId") == evidence_id, "selected bundle evidence ID mismatch")
    candidate = evidence.get("candidate")
    require(isinstance(candidate, dict), "selected bundle candidate evidence is missing")
    for field in ("tag", "url", "sha256"):
        require(selected.get(field) == candidate.get(field), f"selected bundle {field} differs from evidence")
    for category in ("capabilityDenial", "networkDestinations", "visual", "existingProfileMigration"):
        require(
            evidence.get("evidence", {}).get(category, {}).get("status") == "passed",
            f"selected bundle {category} evidence has not passed",
        )
    require(evidence.get("productIntent", {}).get("status") in {"approved", "release-approved"}, "selected bundle product intent is not approved")
    validate_evidence_commit(root, commit, approval, evidence_id, evidence_relative)
    pin = load_json_blob(root, commit, ".seventwos/upstream-pin.json")
    require(candidate.get("repository") == pin.get("repository"), "approved bundle repository differs from web build pin")
    require(selected.get("tag") == pin.get("tag"), "approved bundle tag differs from web build pin")
    source_evidence = candidate.get("provenance", {}).get("sourceArchive", {})
    require(source_evidence.get("url") == pin.get("url"), "approved source URL differs from web build pin")
    require(source_evidence.get("sha256") == pin.get("sha256"), "approved source digest differs from web build pin")
    return selected, candidate, evidence_relative


def sri_sha512(path: Path) -> str:
    digest = hashlib.sha512(path.read_bytes()).digest()
    return "sha512-" + base64.b64encode(digest).decode()


def add_file(tar: tarfile.TarFile, name: str, content: bytes) -> None:
    info = tarfile.TarInfo(name)
    info.size = len(content)
    info.mode = 0o644
    info.mtime = 0
    info.uid = info.gid = 0
    info.uname = info.gname = "root"
    tar.addfile(info, io.BytesIO(content))


def generation_manifest(
    root: Path,
    policy: dict[str, Any],
    commit: str,
    repository_archive: bytes,
    paths: list[str],
    scan_status: Path | None,
    upstream_source: Path | None,
    web_bundle: Path | None,
    native_source: Path | None,
) -> dict[str, Any]:
    version = release_version(root, commit)
    scan = validate_scan_status(root, policy, commit, scan_status)
    manifest: dict[str, Any] = {
        "schemaVersion": 1,
        "format": "seventwos-corresponding-source-v1",
        "version": version,
        "sourceUrl": source_url(policy, version),
        "repository": {
            "commit": commit,
            "digest": sha256_bytes(repository_archive),
            "trackedFiles": len(paths),
        },
        "credentialScan": scan,
        "notices": policy["notices"],
    }
    if upstream_source is None and web_bundle is None and native_source is None:
        return manifest

    selected, candidate, evidence_relative = selected_bundle(root, policy, commit)
    require(upstream_source is not None and upstream_source.is_file(), "approved upstream source archive is required")
    require(web_bundle is not None and web_bundle.is_file(), "pinned web bundle is required")
    require(native_source is not None and native_source.is_file(), "native dependency source archive is required")
    require(sha256(web_bundle) == selected["sha256"], "web bundle digest does not match approved evidence")
    source_evidence = candidate.get("provenance", {}).get("sourceArchive", {})
    require(sha256(upstream_source) == source_evidence.get("sha256"), "upstream source archive digest does not match evidence")
    native = policy["nativeSource"]
    require(sri_sha512(native_source) == native["integrity"], "matrix-seshat source integrity mismatch")
    manifest["webBundle"] = {
        "tag": selected["tag"],
        "url": selected["url"],
        "bundleDigest": selected["sha256"],
        "upstreamCommit": candidate["provenance"]["commitSha"],
        "upstreamSourceDigest": sha256(upstream_source),
        "evidencePath": evidence_relative,
        "evidenceDigest": sha256_bytes(git_blob(root, commit, evidence_relative)),
    }
    manifest["nativeSource"] = {
        "package": native["package"],
        "version": native["version"],
        "url": native["url"],
        "packageDigest": sha256(native_source),
        "integrity": native["integrity"],
    }
    return manifest


def archive(args: argparse.Namespace) -> None:
    root = Path(args.root).resolve()
    commit = git(root, "rev-parse", "HEAD").decode().strip()
    if args.commit:
        require(args.commit == commit, "release commit is not the checked-out commit")
    require_clean_tree(root, commit)
    policy_path = Path(args.policy).resolve() if args.policy else root / ".seventwos/release-compliance.json"
    policy = validate_policy(root, policy_path, commit)
    if args.resolve_selection:
        selected, candidate, evidence_relative = selected_bundle(root, policy, commit)
        resolution = {
            "schemaVersion": 1,
            "evidenceCommit": policy["approvedUpstream"]["evidenceCommit"],
            "evidenceId": selected["evidenceId"],
            "evidencePath": evidence_relative,
            "tag": selected["tag"],
            "bundleUrl": selected["url"],
            "bundleSha256": selected["sha256"],
            "sourceUrl": candidate["provenance"]["sourceArchive"]["url"],
            "sourceSha256": candidate["provenance"]["sourceArchive"]["sha256"],
            "upstreamCommit": candidate["provenance"]["commitSha"],
        }
        Path(args.output).resolve().write_bytes(canonical(resolution))
        return
    paths = validate_repository(root, policy, commit)
    repository_archive = git(root, "-c", "core.autocrlf=false", "archive", "--format=tar", f"--prefix=repository/", commit)
    manifest = generation_manifest(
        root,
        policy,
        commit,
        repository_archive,
        paths,
        Path(args.scan_status).resolve() if args.scan_status else None,
        Path(args.upstream_source).resolve() if args.upstream_source else None,
        Path(args.web_bundle).resolve() if args.web_bundle else None,
        Path(args.native_source).resolve() if args.native_source else None,
    )
    version = release_version(root, commit)
    prefix = f"seventwos-desktop-{version}"
    output = Path(args.output).resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("wb") as raw_archive:
        with gzip.GzipFile(filename="", mode="wb", fileobj=raw_archive, mtime=0) as compressed:
            with tarfile.open(fileobj=compressed, mode="w", format=tarfile.PAX_FORMAT) as tar:
                add_file(tar, f"{prefix}/repository.tar", repository_archive)
                add_file(tar, f"{prefix}/generation-manifest.json", canonical(manifest))
                for notice in policy["notices"]:
                    add_file(tar, f"{prefix}/{notice}", git_blob(root, commit, notice))
                if args.release:
                    add_file(tar, f"{prefix}/upstream/element-web.tar.gz", Path(args.upstream_source).read_bytes())
                    add_file(tar, f"{prefix}/native/matrix-seshat.tgz", Path(args.native_source).read_bytes())
    if args.check:
        verify(output, root, policy, commit, release=args.release)
    if args.manifest_output:
        Path(args.manifest_output).resolve().write_bytes(canonical(manifest))


def read_member(archive: tarfile.TarFile, suffix: str) -> bytes:
    matches = [member for member in archive.getmembers() if member.name.endswith(suffix) and member.isfile()]
    require(len(matches) == 1, f"archive must contain exactly one {suffix}")
    extracted = archive.extractfile(matches[0])
    require(extracted is not None, f"could not read {suffix}")
    return extracted.read()


def verify(archive_path: Path, root: Path, policy: dict[str, Any], commit: str, *, release: bool) -> None:
    version = release_version(root, commit)
    with tarfile.open(archive_path, "r:gz") as archive:
        for member in archive.getmembers():
            path = PurePosixPath(member.name)
            require(not path.is_absolute() and ".." not in path.parts, "unsafe archive path")
            require(member.isfile(), f"archive contains a non-file member: {member.name}")
        manifest = load_json_bytes(read_member(archive, "/generation-manifest.json"))
        require(manifest.get("version") == version, "generation manifest version mismatch")
        require(manifest.get("sourceUrl") == source_url(policy, version), "generation manifest source URL mismatch")
        repository = read_member(archive, "/repository.tar")
        require(
            sha256_bytes(repository) == manifest.get("repository", {}).get("digest"),
            "repository.tar digest mismatch",
        )
        exact = git(root, "-c", "core.autocrlf=false", "archive", "--format=tar", "--prefix=repository/", commit)
        require(repository == exact, "repository.tar does not match the exact commit")
        if release:
            web = manifest.get("webBundle")
            native = manifest.get("nativeSource")
            require(isinstance(web, dict), "release source is missing web bundle provenance")
            require(isinstance(native, dict), "release source is missing native source provenance")
            upstream_source = read_member(archive, "/upstream/element-web.tar.gz")
            native_source = read_member(archive, "/native/matrix-seshat.tgz")
            require(
                sha256_bytes(upstream_source) == web.get("upstreamSourceDigest"),
                "upstream source archive hash mismatch",
            )
            require(
                sha256_bytes(native_source) == native.get("packageDigest"),
                "native source archive hash mismatch",
            )
        for notice in policy["notices"]:
            require(read_member(archive, f"/{notice}") == git_blob(root, commit, notice), f"notice mismatch: {notice}")


def load_json_bytes(content: bytes) -> dict[str, Any]:
    value = json.loads(content)
    require(isinstance(value, dict), "generation manifest must be a JSON object")
    return value


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", default=".")
    parser.add_argument("--policy")
    parser.add_argument("--output", required=True)
    parser.add_argument("--commit")
    parser.add_argument("--scan-status")
    parser.add_argument("--release", action="store_true")
    parser.add_argument("--upstream-source")
    parser.add_argument("--web-bundle")
    parser.add_argument("--native-source")
    parser.add_argument("--manifest-output")
    parser.add_argument("--resolve-selection", action="store_true")
    parser.add_argument("--check", action="store_true")
    arguments = parser.parse_args()
    try:
        archive(arguments)
        return 0
    except (ArchiveError, OSError, tarfile.TarError, KeyError, TypeError, json.JSONDecodeError) as error:
        print(f"source archive failed: {error}")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
