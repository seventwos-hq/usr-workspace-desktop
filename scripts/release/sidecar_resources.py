#!/usr/bin/env python3
"""Validate pinned local-inference sidecar inputs and stage a permission-preserving tar archive."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import posixpath
import re
import stat
import sys
import tarfile
from collections.abc import Mapping
from pathlib import Path
from urllib.parse import urlparse

PINNED_SIDECAR_COMMIT = "ddb16abece721bcde89620e486bb102dd68ed60a"
RESOURCE_MANIFEST_FORMAT = "s2-desktop-resources-v1"
OPENMDW_LICENSE_SPDX = "OpenMDW-1.1"
RUNTIME_EXECUTABLE_NAMES = frozenset({"s2-infer-bridge", "s2-infer-bridge.exe"})
REQUIRED_LICENSE_FILES = frozenset({"LICENSE", "NOTICE"})
REQUIRED_COMMON_FILES = frozenset({"models.lock", "resources.json"}) | REQUIRED_LICENSE_FILES
ALLOWED_STAGED_FILES = RUNTIME_EXECUTABLE_NAMES | REQUIRED_COMMON_FILES
RAW_BASE_WEIGHT_EXTENSIONS = (".safetensors", ".gguf", ".bin", ".pt", ".pth", ".ckpt", ".onnx")
RAW_BASE_NAME_RE = re.compile(r"(?:^|[/\\_-])(raw[-_]?base|base[-_]?model)(?:$|[/\\._-])", re.IGNORECASE)
EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
FORBIDDEN_GITHUB_REPOS = frozenset({"seventwos-hq/usr-sidecar"})

HEX_64_LOWER_RE = re.compile(r"^[0-9a-f]{64}$")
HEX_64_ANY_RE = re.compile(r"^[0-9a-fA-F]{64}$")
HEX_128_ANY_RE = re.compile(r"^[0-9a-fA-F]{128}$")
ALL_ZERO_64_RE = re.compile(r"^0{64}$")
MAX_MANIFEST_BYTES = 1024 * 1024


class SidecarResourceError(ValueError):
    """Raised when sidecar pin inputs, archive layout, permissions, or manifest verification fail."""


def _is_periodic_placeholder(hex64: str) -> bool:
    return any(hex64 == hex64[:period] * (64 // period) for period in (1, 2, 4, 8, 16))


def validate_hex_64(value: str | None, name: str, *, reject_placeholders: bool = False) -> str:
    if not value or not HEX_64_LOWER_RE.fullmatch(value):
        raise SidecarResourceError(f"{name} must be exactly 64 lowercase hexadecimal characters")
    if ALL_ZERO_64_RE.fullmatch(value):
        raise SidecarResourceError(f"{name} must not be an all-zero placeholder")
    if reject_placeholders:
        if value == EMPTY_SHA256 or _is_periodic_placeholder(value):
            raise SidecarResourceError(f"{name} must be a real release archive SHA-256 digest, not a placeholder")
    return value


def validate_sidecar_url(url: str | None) -> str:
    if not url or any(ch.isspace() for ch in url):
        raise SidecarResourceError(
            "SIDECAR_URL must be a configured https:// release archive URL "
            "(set vars.SIDECAR_URL once openclaw/s2-infer-bridge publishes a release)"
        )
    parsed = urlparse(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username is not None or parsed.password is not None:
        raise SidecarResourceError("SIDECAR_URL must be a valid https:// URL without embedded credentials")
    if not parsed.path or parsed.path == "/":
        raise SidecarResourceError("SIDECAR_URL must reference a release archive path")
    host = parsed.hostname.lower()
    normalized_path = posixpath.normpath(parsed.path).lstrip("/").lower()
    if host == "github.com":
        parts = normalized_path.split("/")
        if len(parts) >= 2 and f"{parts[0]}/{parts[1]}" in FORBIDDEN_GITHUB_REPOS:
            raise SidecarResourceError(
                "SIDECAR_URL points to the nonexistent github.com/seventwos-hq/usr-sidecar repository; "
                "configure vars.SIDECAR_URL with the published openclaw/s2-infer-bridge release archive"
            )
    return url


def validate_pin_env(env: Mapping[str, str]) -> dict[str, str]:
    return {
        "SIDECAR_URL": validate_sidecar_url(env.get("SIDECAR_URL")),
        "SIDECAR_SHA256": validate_hex_64(env.get("SIDECAR_SHA256"), "SIDECAR_SHA256", reject_placeholders=True),
        "PACKAGED_RESOURCE_PUBLIC_KEY": validate_hex_64(
            env.get("PACKAGED_RESOURCE_PUBLIC_KEY"), "PACKAGED_RESOURCE_PUBLIC_KEY"
        ),
        "PACKAGED_MODEL_PIN_PUBLIC_KEY": validate_hex_64(
            env.get("PACKAGED_MODEL_PIN_PUBLIC_KEY"), "PACKAGED_MODEL_PIN_PUBLIC_KEY"
        ),
    }


def _normalize_member_parts(member_name: str) -> list[str]:
    if not member_name or member_name.startswith("/") or "\\" in member_name:
        raise SidecarResourceError(f"unsafe archive member path: {member_name!r}")
    trimmed = member_name
    while trimmed.startswith("./"):
        trimmed = trimmed[2:]
    trimmed = trimmed.rstrip("/")
    if not trimmed:
        return []
    parts = trimmed.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise SidecarResourceError(f"unsafe archive member path: {member_name!r}")
    return parts


def assert_no_raw_base_artifacts(entries: list[str] | set[str] | tuple[str, ...]) -> None:
    for raw_entry in entries:
        entry = raw_entry.strip()
        if not entry:
            continue
        lower = entry.lower()
        if lower.endswith(RAW_BASE_WEIGHT_EXTENSIONS) or RAW_BASE_NAME_RE.search(lower):
            raise SidecarResourceError(f"raw base model artifact {entry!r} is forbidden in sidecar archive")


def validate_license_and_notice(staged_files: Mapping[str, tuple[bytes, int]]) -> None:
    found_openmdw = False
    for name in sorted(REQUIRED_LICENSE_FILES):
        if name not in staged_files:
            raise SidecarResourceError(f"missing required staged license file: {name!r}")
        raw_bytes = staged_files[name][0]
        try:
            text = raw_bytes.decode("utf-8")
        except UnicodeDecodeError as error:
            raise SidecarResourceError(f"staged {name} must be valid UTF-8") from error
        if not text.strip():
            raise SidecarResourceError(f"staged {name} must not be empty")
        if OPENMDW_LICENSE_SPDX in text:
            found_openmdw = True
    if not found_openmdw:
        raise SidecarResourceError(f"staged LICENSE/NOTICE must declare {OPENMDW_LICENSE_SPDX}")


def validate_models_lock_no_raw_bases(models_lock_bytes: bytes) -> None:
    try:
        parsed = json.loads(models_lock_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise SidecarResourceError(f"invalid models.lock: {error}") from error
    if not isinstance(parsed, dict):
        raise SidecarResourceError("models.lock must contain a JSON object")
    models = parsed.get("models")
    if not isinstance(models, list):
        raise SidecarResourceError("models.lock models field must be a JSON array")
    for item in models:
        if not isinstance(item, dict):
            raise SidecarResourceError("models.lock entries must be JSON objects")
        if item.get("rawBase") is True or item.get("raw_base") is True:
            raise SidecarResourceError("models.lock must not ship raw base models")
        for field in ("id", "name", "path", "filename", "artifact"):
            val = item.get(field)
            if val is not None and not isinstance(val, str):
                raise SidecarResourceError(f"models.lock field {field!r} must be a string")
            if isinstance(val, str):
                assert_no_raw_base_artifacts([val])


def stage_sidecar_archive(
    archive_path: Path,
    output_tar: Path,
    *,
    resource_public_key: str,
    model_pin_public_key: str,
) -> dict[str, object]:
    validate_hex_64(resource_public_key, "PACKAGED_RESOURCE_PUBLIC_KEY")
    validate_hex_64(model_pin_public_key, "PACKAGED_MODEL_PIN_PUBLIC_KEY")

    if not archive_path.is_file():
        raise SidecarResourceError(f"sidecar archive not found: {archive_path}")

    staged_files: dict[str, tuple[bytes, int]] = {}
    saw_root_dir = False

    with tarfile.open(archive_path, mode="r:*") as tar:
        for member in tar.getmembers():
            parts = _normalize_member_parts(member.name)
            if not parts:
                if not member.isdir():
                    raise SidecarResourceError(f"unexpected archive root entry: {member.name!r}")
                continue
            if parts[0] != "local-inference":
                raise SidecarResourceError(f"archive must contain only a top-level local-inference/ directory: {member.name!r}")
            if len(parts) == 1:
                if not member.isdir() or member.issym() or member.islnk():
                    raise SidecarResourceError("local-inference archive root must be a directory")
                if (member.mode & 0o022) != 0:
                    raise SidecarResourceError("local-inference directory must not be group- or world-writable")
                saw_root_dir = True
                continue
            if len(parts) != 2:
                raise SidecarResourceError(f"unexpected nested archive entry: {member.name!r}")
            if not member.isfile() or member.issym() or member.islnk():
                raise SidecarResourceError(f"staged entry must be a regular non-symlink file: {member.name!r}")
            if (member.mode & 0o022) != 0:
                raise SidecarResourceError(f"staged file {parts[1]!r} must not be group- or world-writable")
            filename = parts[1]
            if filename in staged_files:
                raise SidecarResourceError(f"duplicate staged file in archive: {filename!r}")
            if filename == "s2-infer-bridge" and (member.mode & stat.S_IXUSR) == 0:
                raise SidecarResourceError("s2-infer-bridge executable must have owner execute permission (+x)")
            extracted = tar.extractfile(member)
            if extracted is None:
                raise SidecarResourceError(f"cannot read staged file from archive: {filename!r}")
            staged_files[filename] = (extracted.read(), stat.S_IMODE(member.mode))

    if not saw_root_dir and not staged_files:
        raise SidecarResourceError("archive does not contain a local-inference/ directory")

    file_names = set(staged_files.keys())
    assert_no_raw_base_artifacts(sorted(file_names))
    unexpected = file_names - ALLOWED_STAGED_FILES
    if unexpected:
        raise SidecarResourceError(
            f"unexpected staged resource filenames {sorted(unexpected)}; "
            f"expected runtime layout {sorted(ALLOWED_STAGED_FILES)}"
        )
    missing_common = REQUIRED_COMMON_FILES - file_names
    if missing_common:
        raise SidecarResourceError(f"missing required staged resource files: {sorted(missing_common)}")
    validate_license_and_notice(staged_files)
    validate_models_lock_no_raw_bases(staged_files["models.lock"][0])
    if not (file_names & RUNTIME_EXECUTABLE_NAMES):
        raise SidecarResourceError(
            f"staged resources must include at least one runtime executable ({sorted(RUNTIME_EXECUTABLE_NAMES)})"
        )

    manifest_bytes = staged_files["resources.json"][0]
    if len(manifest_bytes) > MAX_MANIFEST_BYTES:
        raise SidecarResourceError("resources.json exceeds maximum allowed size")
    try:
        manifest = json.loads(manifest_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise SidecarResourceError(f"invalid resources.json: {error}") from error
    if not isinstance(manifest, dict):
        raise SidecarResourceError("resources.json must contain a JSON object")

    if manifest.get("format") != RESOURCE_MANIFEST_FORMAT:
        raise SidecarResourceError(f"resources.json format must be {RESOURCE_MANIFEST_FORMAT!r}")
    if manifest.get("sidecarCommit") != PINNED_SIDECAR_COMMIT:
        raise SidecarResourceError("resources.json sidecarCommit does not match PINNED_SIDECAR_COMMIT")
    if manifest.get("modelPinPublicKey") != model_pin_public_key:
        raise SidecarResourceError("resources.json modelPinPublicKey does not match PACKAGED_MODEL_PIN_PUBLIC_KEY")
    signature = manifest.get("signature")
    if not isinstance(signature, str) or not HEX_128_ANY_RE.fullmatch(signature):
        raise SidecarResourceError("resources.json signature must be a 128-character hexadecimal Ed25519 signature")

    resources = manifest.get("resources")
    if not isinstance(resources, dict):
        raise SidecarResourceError("resources.json resources field must be a JSON object")
    expected_resource_keys = file_names - {"resources.json"}
    if set(resources.keys()) != expected_resource_keys:
        raise SidecarResourceError(
            f"resources.json keys {sorted(resources.keys())} do not match staged files {sorted(expected_resource_keys)}"
        )
    for name in sorted(expected_resource_keys):
        expected_digest = resources[name]
        if not isinstance(expected_digest, str) or not HEX_64_ANY_RE.fullmatch(expected_digest):
            raise SidecarResourceError(f"resources.json digest for {name!r} must be a 64-character hex SHA-256")
        actual_digest = hashlib.sha256(staged_files[name][0]).hexdigest()
        if actual_digest != expected_digest.lower():
            raise SidecarResourceError(f"SHA-256 mismatch for staged file {name!r}")

    output_tar.parent.mkdir(parents=True, exist_ok=True)
    tmp_output = output_tar.with_name(f".{output_tar.name}.tmp")
    try:
        with tarfile.open(tmp_output, mode="w", format=tarfile.USTAR_FORMAT) as out_tar:
            root_info = tarfile.TarInfo("local-inference")
            root_info.type = tarfile.DIRTYPE
            root_info.mode = 0o755
            root_info.uid = 0
            root_info.gid = 0
            root_info.uname = ""
            root_info.gname = ""
            root_info.mtime = 0
            out_tar.addfile(root_info)

            for name in sorted(file_names):
                payload, _source_mode = staged_files[name]
                info = tarfile.TarInfo(f"local-inference/{name}")
                info.size = len(payload)
                info.mode = 0o755 if name == "s2-infer-bridge" else 0o644
                info.uid = 0
                info.gid = 0
                info.uname = ""
                info.gname = ""
                info.mtime = 0
                out_tar.addfile(info, io.BytesIO(payload))
        os.replace(tmp_output, output_tar)
    except BaseException:
        tmp_output.unlink(missing_ok=True)
        raise

    return {
        "files": sorted(file_names),
        "sidecarCommit": PINNED_SIDECAR_COMMIT,
        "output": str(output_tar),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command", required=True)

    subparsers.add_parser("validate-pin", help="Validate SIDECAR_URL, SIDECAR_SHA256, and trust-anchor env vars")

    stage_parser = subparsers.add_parser("stage", help="Verify downloaded sidecar archive and write local-inference.tar")
    stage_parser.add_argument("--archive", required=True, type=Path, help="Downloaded and checksum-verified sidecar archive")
    stage_parser.add_argument("--output", required=True, type=Path, help="Destination permission-preserving tar archive")

    args = parser.parse_args(argv)
    try:
        if args.command == "validate-pin":
            validate_pin_env(os.environ)
            return 0
        if args.command == "stage":
            result = stage_sidecar_archive(
                args.archive,
                args.output,
                resource_public_key=os.environ.get("PACKAGED_RESOURCE_PUBLIC_KEY", ""),
                model_pin_public_key=os.environ.get("PACKAGED_MODEL_PIN_PUBLIC_KEY", ""),
            )
            print(json.dumps(result))
            return 0
    except SidecarResourceError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
