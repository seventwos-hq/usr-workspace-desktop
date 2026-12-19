"""Unit and workflow-contract tests for desktop v0.1.4 sidecar staging."""

from __future__ import annotations

import hashlib
import importlib.util
import io
import json
import stat
import tarfile
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MODULE_PATH = ROOT / "scripts/release/sidecar_resources.py"
SPEC = importlib.util.spec_from_file_location("sidecar_resources", MODULE_PATH)
assert SPEC and SPEC.loader
SR = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(SR)

VALID_RESOURCE_KEY = hashlib.sha256(b"test-resource-key").hexdigest()
VALID_MODEL_KEY = hashlib.sha256(b"test-model-pin-key").hexdigest()
VALID_ARCHIVE_SHA256 = hashlib.sha256(b"authenticated-sidecar-release-archive").hexdigest()
VALID_SIGNATURE = "ab" * 64
VALID_URL = "https://releases.seventwos.com/s2-infer-bridge/ddb16abece72/s2-infer-bridge.tar.gz"


def build_tar_gz(dest: Path, entries: list[tuple[str, bytes | None, int, str]]) -> Path:
    with tarfile.open(dest, mode="w:gz") as tar:
        for name, data, mode, kind in entries:
            info = tarfile.TarInfo(name)
            info.mode = mode
            if kind == "dir":
                info.type = tarfile.DIRTYPE
                tar.addfile(info)
            elif kind == "symlink":
                info.type = tarfile.SYMTYPE
                info.linkname = data.decode("utf-8") if data else "target"
                tar.addfile(info)
            else:
                assert data is not None
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
    return dest


def make_manifest(files: dict[str, bytes], *, overrides: dict[str, object] | None = None) -> bytes:
    payload: dict[str, object] = {
        "format": SR.RESOURCE_MANIFEST_FORMAT,
        "sidecarCommit": SR.PINNED_SIDECAR_COMMIT,
        "modelPinPublicKey": VALID_MODEL_KEY,
        "resources": {name: hashlib.sha256(content).hexdigest() for name, content in files.items()},
        "signature": VALID_SIGNATURE,
    }
    if overrides:
        payload.update(overrides)
    return json.dumps(payload).encode("utf-8")


class SidecarPinValidationTests(unittest.TestCase):
    def _base_env(self) -> dict[str, str]:
        return {
            "SIDECAR_URL": VALID_URL,
            "SIDECAR_SHA256": VALID_ARCHIVE_SHA256,
            "PACKAGED_RESOURCE_PUBLIC_KEY": VALID_RESOURCE_KEY,
            "PACKAGED_MODEL_PIN_PUBLIC_KEY": VALID_MODEL_KEY,
        }

    def test_accepts_valid_pin_environment(self) -> None:
        validated = SR.validate_pin_env(self._base_env())
        self.assertEqual(validated["SIDECAR_SHA256"], VALID_ARCHIVE_SHA256)
        self.assertEqual(validated["SIDECAR_URL"], VALID_URL)

    def test_rejects_short_62_char_or_uppercase_or_placeholder_sha256(self) -> None:
        bad_digests = [
            "",
            "c18e47e6ecdd78f962c7e310abddafe03eb6f779b8bb89664b31c46271d34e",  # 62 chars (PR #42 bug)
            VALID_ARCHIVE_SHA256.upper(),
            "0" * 64,
            "a" * 64,
            "deadbeef" * 8,
            "0123456789abcdef" * 4,
            SR.EMPTY_SHA256,
        ]
        for digest in bad_digests:
            with self.subTest(digest=digest):
                env = self._base_env()
                env["SIDECAR_SHA256"] = digest
                with self.assertRaises(SR.SidecarResourceError):
                    SR.validate_pin_env(env)

    def test_rejects_nonexistent_usr_sidecar_and_non_https_urls(self) -> None:
        bad_urls = [
            "",
            "http://releases.seventwos.com/sidecar.tar.gz",
            "https://github.com/seventwos-hq/usr-sidecar/releases/download/sidecar-v0.1.4/sidecar-v0.1.4.tar.gz",
            "https://GITHUB.COM/Seventwos-HQ/usr-sidecar/releases/latest/download/sidecar.tar.gz",
            "https://user:pass@releases.seventwos.com/sidecar.tar.gz",
            "https://releases.seventwos.com/sidecar.tar.gz extra",
        ]
        for url in bad_urls:
            with self.subTest(url=url):
                env = self._base_env()
                env["SIDECAR_URL"] = url
                with self.assertRaises(SR.SidecarResourceError):
                    SR.validate_pin_env(env)


class SidecarStagingTests(unittest.TestCase):
    def test_stages_aligned_runtime_files_and_preserves_unix_execute_bit(self) -> None:
        unix_bin = b"#!/bin/sh\necho s2-infer-bridge\n"
        win_bin = b"MZ-s2-infer-bridge-exe"
        models_lock = b'{"models":[]}\n'
        license_bytes = b"Licensed under OpenMDW-1.1\n"
        notice_bytes = b"Seventwos s2-infer-bridge notice\n"
        manifest = make_manifest(
            {
                "s2-infer-bridge": unix_bin,
                "s2-infer-bridge.exe": win_bin,
                "models.lock": models_lock,
                "LICENSE": license_bytes,
                "NOTICE": notice_bytes,
            }
        )
        with tempfile.TemporaryDirectory() as tmp:
            archive = build_tar_gz(
                Path(tmp) / "sidecar.tar.gz",
                [
                    ("local-inference", None, 0o755, "dir"),
                    ("local-inference/s2-infer-bridge", unix_bin, 0o755, "file"),
                    ("local-inference/s2-infer-bridge.exe", win_bin, 0o644, "file"),
                    ("local-inference/models.lock", models_lock, 0o644, "file"),
                    ("local-inference/LICENSE", license_bytes, 0o644, "file"),
                    ("local-inference/NOTICE", notice_bytes, 0o644, "file"),
                    ("local-inference/resources.json", manifest, 0o644, "file"),
                ],
            )
            out_tar = Path(tmp) / "local-inference.tar"
            summary = SR.stage_sidecar_archive(
                archive,
                out_tar,
                resource_public_key=VALID_RESOURCE_KEY,
                model_pin_public_key=VALID_MODEL_KEY,
            )
            self.assertEqual(
                summary["files"],
                ["LICENSE", "NOTICE", "models.lock", "resources.json", "s2-infer-bridge", "s2-infer-bridge.exe"],
            )
            with tarfile.open(out_tar, mode="r:") as staged:
                members = {m.name: m for m in staged.getmembers()}
                self.assertIn("local-inference/s2-infer-bridge", members)
                self.assertEqual(stat.S_IMODE(members["local-inference/s2-infer-bridge"].mode), 0o755)
                self.assertEqual(stat.S_IMODE(members["local-inference/s2-infer-bridge.exe"].mode), 0o644)
                self.assertEqual(stat.S_IMODE(members["local-inference/models.lock"].mode), 0o644)
                self.assertEqual(stat.S_IMODE(members["local-inference/LICENSE"].mode), 0o644)
                self.assertEqual(stat.S_IMODE(members["local-inference/NOTICE"].mode), 0o644)
                self.assertEqual(stat.S_IMODE(members["local-inference/resources.json"].mode), 0o644)

    def test_rejects_legacy_mismatched_filenames(self) -> None:
        sidecar = b"binary"
        models_lock = b"{}"
        manifest = make_manifest({"sidecar": sidecar, "models.lock.json": models_lock})
        with tempfile.TemporaryDirectory() as tmp:
            archive = build_tar_gz(
                Path(tmp) / "legacy.tar.gz",
                [
                    ("local-inference", None, 0o755, "dir"),
                    ("local-inference/sidecar", sidecar, 0o755, "file"),
                    ("local-inference/models.lock.json", models_lock, 0o644, "file"),
                    ("local-inference/resources.manifest.json", manifest, 0o644, "file"),
                ],
            )
            with self.assertRaisesRegex(SR.SidecarResourceError, "unexpected staged resource filenames"):
                SR.stage_sidecar_archive(
                    archive,
                    Path(tmp) / "local-inference.tar",
                    resource_public_key=VALID_RESOURCE_KEY,
                    model_pin_public_key=VALID_MODEL_KEY,
                )

    def test_rejects_non_executable_or_group_writable_unix_sidecar(self) -> None:
        unix_bin = b"binary"
        models_lock = b"{}"
        manifest = make_manifest({"s2-infer-bridge": unix_bin, "models.lock": models_lock})
        for mode, pattern in ((0o644, r"execute permission"), (0o775, r"group- or world-writable")):
            with self.subTest(mode=oct(mode)), tempfile.TemporaryDirectory() as tmp:
                archive = build_tar_gz(
                    Path(tmp) / "bad-mode.tar.gz",
                    [
                        ("local-inference", None, 0o755, "dir"),
                        ("local-inference/s2-infer-bridge", unix_bin, mode, "file"),
                        ("local-inference/models.lock", models_lock, 0o644, "file"),
                        ("local-inference/resources.json", manifest, 0o644, "file"),
                    ],
                )
                with self.assertRaisesRegex(SR.SidecarResourceError, pattern):
                    SR.stage_sidecar_archive(
                        archive,
                        Path(tmp) / "local-inference.tar",
                        resource_public_key=VALID_RESOURCE_KEY,
                        model_pin_public_key=VALID_MODEL_KEY,
                    )

    def test_rejects_tampered_file_hash_and_symlinks(self) -> None:
        unix_bin = b"binary"
        models_lock = b'{"models":[]}\n'
        license_bytes = b"OpenMDW-1.1\n"
        notice_bytes = b"Notice\n"
        manifest = make_manifest(
            {
                "s2-infer-bridge": unix_bin,
                "models.lock": models_lock,
                "LICENSE": license_bytes,
                "NOTICE": notice_bytes,
            }
        )
        with tempfile.TemporaryDirectory() as tmp:
            archive = build_tar_gz(
                Path(tmp) / "tampered.tar.gz",
                [
                    ("local-inference", None, 0o755, "dir"),
                    ("local-inference/s2-infer-bridge", b"tampered", 0o755, "file"),
                    ("local-inference/models.lock", models_lock, 0o644, "file"),
                    ("local-inference/LICENSE", license_bytes, 0o644, "file"),
                    ("local-inference/NOTICE", notice_bytes, 0o644, "file"),
                    ("local-inference/resources.json", manifest, 0o644, "file"),
                ],
            )
            with self.assertRaisesRegex(SR.SidecarResourceError, "SHA-256 mismatch"):
                SR.stage_sidecar_archive(
                    archive,
                    Path(tmp) / "local-inference.tar",
                    resource_public_key=VALID_RESOURCE_KEY,
                    model_pin_public_key=VALID_MODEL_KEY,
                )

            symlink_archive = build_tar_gz(
                Path(tmp) / "symlink.tar.gz",
                [
                    ("local-inference", None, 0o755, "dir"),
                    ("local-inference/s2-infer-bridge", b"/bin/sh", 0o755, "symlink"),
                    ("local-inference/models.lock", models_lock, 0o644, "file"),
                    ("local-inference/LICENSE", license_bytes, 0o644, "file"),
                    ("local-inference/NOTICE", notice_bytes, 0o644, "file"),
                    ("local-inference/resources.json", manifest, 0o644, "file"),
                ],
            )
            with self.assertRaisesRegex(SR.SidecarResourceError, "regular non-symlink"):
                SR.stage_sidecar_archive(
                    symlink_archive,
                    Path(tmp) / "local-inference.tar",
                    resource_public_key=VALID_RESOURCE_KEY,
                    model_pin_public_key=VALID_MODEL_KEY,
                )

    def test_enforces_openmdw_license_notice_and_rejects_raw_bases(self) -> None:
        unix_bin = b"binary"
        models_lock = b'{"models":[]}\n'
        license_bytes = b"Apache-2.0\n"
        notice_bytes = b"Notice\n"
        manifest = make_manifest(
            {
                "s2-infer-bridge": unix_bin,
                "models.lock": models_lock,
                "LICENSE": license_bytes,
                "NOTICE": notice_bytes,
            }
        )
        with tempfile.TemporaryDirectory() as tmp:
            bad_license = build_tar_gz(
                Path(tmp) / "bad-license.tar.gz",
                [
                    ("local-inference", None, 0o755, "dir"),
                    ("local-inference/s2-infer-bridge", unix_bin, 0o755, "file"),
                    ("local-inference/models.lock", models_lock, 0o644, "file"),
                    ("local-inference/LICENSE", license_bytes, 0o644, "file"),
                    ("local-inference/NOTICE", notice_bytes, 0o644, "file"),
                    ("local-inference/resources.json", manifest, 0o644, "file"),
                ],
            )
            with self.assertRaisesRegex(SR.SidecarResourceError, "OpenMDW-1.1"):
                SR.stage_sidecar_archive(
                    bad_license,
                    Path(tmp) / "local-inference.tar",
                    resource_public_key=VALID_RESOURCE_KEY,
                    model_pin_public_key=VALID_MODEL_KEY,
                )

            raw_base_lock = b'{"models":[{"id":"base","filename":"model.safetensors"}]}\n'
            openmdw_license = b"OpenMDW-1.1\n"
            raw_manifest = make_manifest(
                {
                    "s2-infer-bridge": unix_bin,
                    "models.lock": raw_base_lock,
                    "LICENSE": openmdw_license,
                    "NOTICE": notice_bytes,
                }
            )
            raw_base_archive = build_tar_gz(
                Path(tmp) / "raw-base.tar.gz",
                [
                    ("local-inference", None, 0o755, "dir"),
                    ("local-inference/s2-infer-bridge", unix_bin, 0o755, "file"),
                    ("local-inference/models.lock", raw_base_lock, 0o644, "file"),
                    ("local-inference/LICENSE", openmdw_license, 0o644, "file"),
                    ("local-inference/NOTICE", notice_bytes, 0o644, "file"),
                    ("local-inference/resources.json", raw_manifest, 0o644, "file"),
                ],
            )
            with self.assertRaisesRegex(SR.SidecarResourceError, "forbidden"):
                SR.stage_sidecar_archive(
                    raw_base_archive,
                    Path(tmp) / "local-inference.tar",
                    resource_public_key=VALID_RESOURCE_KEY,
                    model_pin_public_key=VALID_MODEL_KEY,
                )

    def test_rejects_malformed_models_lock_and_missing_license_entries(self) -> None:
        cases = (
            (b"\xff\xfe", r"invalid models\.lock"),
            (b"{not-json", r"invalid models\.lock"),
            (b"[]", r"must contain a JSON object"),
            (b"{}", r"models field must be a JSON array"),
            (b'{"models":{}}', r"models field must be a JSON array"),
            (b'{"models":["bad"]}', r"entries must be JSON objects"),
            (b'{"models":[{"id":123}]}', r"must be a string"),
        )
        for payload, pattern in cases:
            with self.subTest(payload=payload):
                with self.assertRaisesRegex(SR.SidecarResourceError, pattern):
                    SR.validate_models_lock_no_raw_bases(payload)

        with self.assertRaisesRegex(SR.SidecarResourceError, "missing required staged license file"):
            SR.validate_license_and_notice({"LICENSE": (b"OpenMDW-1.1\n", 0o644)})

        unix_bin = b"#!/bin/sh\necho s2-infer-bridge\n"
        bad_lock = b"{bad-json"
        openmdw_license = b"OpenMDW-1.1\n"
        notice_bytes = b"Seventwos s2-infer-bridge notice\n"
        manifest = make_manifest(
            {
                "s2-infer-bridge": unix_bin,
                "models.lock": bad_lock,
                "LICENSE": openmdw_license,
                "NOTICE": notice_bytes,
            }
        )
        with tempfile.TemporaryDirectory() as tmp:
            bad_archive = build_tar_gz(
                Path(tmp) / "bad-lock.tar.gz",
                [
                    ("local-inference", None, 0o755, "dir"),
                    ("local-inference/s2-infer-bridge", unix_bin, 0o755, "file"),
                    ("local-inference/models.lock", bad_lock, 0o644, "file"),
                    ("local-inference/LICENSE", openmdw_license, 0o644, "file"),
                    ("local-inference/NOTICE", notice_bytes, 0o644, "file"),
                    ("local-inference/resources.json", manifest, 0o644, "file"),
                ],
            )
            with self.assertRaisesRegex(SR.SidecarResourceError, r"invalid models\.lock"):
                SR.stage_sidecar_archive(
                    bad_archive,
                    Path(tmp) / "local-inference.tar",
                    resource_public_key=VALID_RESOURCE_KEY,
                    model_pin_public_key=VALID_MODEL_KEY,
                )


class DesktopSidecarWorkflowContractTests(unittest.TestCase):
    def test_prepare_workflow_enforces_pin_validation_runtime_layout_and_tar_transfer(self) -> None:
        prepare = (ROOT / ".github/workflows/build_desktop_prepare.yaml").read_text(encoding="utf-8")
        self.assertNotIn("c18e47e6ecdd78f962c7e310abddafe03eb6f779b8bb89664b31c46271d34e", prepare)
        self.assertNotIn("seventwos-hq/usr-sidecar", prepare)
        self.assertNotIn("resources.manifest.json", prepare)
        self.assertNotIn("models.lock.json", prepare)
        self.assertIn("SIDECAR_URL: ${{ vars.SIDECAR_URL }}", prepare)
        self.assertIn("SIDECAR_SHA256: ${{ vars.SIDECAR_SHA256 }}", prepare)
        self.assertIn("python3 scripts/release/sidecar_resources.py validate-pin", prepare)
        sha_guard_idx = prepare.index('[[ "$SIDECAR_SHA256" =~ ^[0-9a-f]{64}$ ]]')
        sha_check_idx = prepare.index("sha256sum --check --strict")
        self.assertLess(sha_guard_idx, sha_check_idx)
        self.assertIn("apps/desktop/local-inference.tar", prepare)
        self.assertNotIn("\n                      apps/desktop/local-inference\n", prepare)

    def test_platform_workflows_unpack_local_inference_tar_and_verify_permissions(self) -> None:
        for rel in (
            ".github/workflows/build_desktop_linux.yaml",
            ".github/workflows/build_desktop_macos.yaml",
        ):
            text = (ROOT / rel).read_text(encoding="utf-8")
            self.assertIn("tar -xpf local-inference.tar", text, rel)
            self.assertIn("test -x local-inference/s2-infer-bridge", text, rel)
            self.assertIn("test -f local-inference/models.lock", text, rel)
            self.assertIn("test -f local-inference/resources.json", text, rel)

        windows = (ROOT / ".github/workflows/build_desktop_windows.yaml").read_text(encoding="utf-8")
        self.assertIn("tar -xf local-inference.tar", windows)
        self.assertIn("test -f local-inference/s2-infer-bridge.exe", windows)
        self.assertIn("test -f local-inference/models.lock", windows)
        self.assertIn("test -f local-inference/resources.json", windows)


if __name__ == "__main__":
    unittest.main()
