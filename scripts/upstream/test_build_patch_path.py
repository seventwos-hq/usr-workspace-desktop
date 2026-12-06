from pathlib import Path
import subprocess
import io
import inspect
import tarfile
import tempfile
import importlib.util
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]

MODULE_PATH = ROOT / "scripts/upstream/build_webapp.py"
SPEC = importlib.util.spec_from_file_location("build_webapp", MODULE_PATH)
assert SPEC and SPEC.loader
BW = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(BW)

VERIFY_PATH = ROOT / "scripts/upstream/upstream_verify.py"
VERIFY_SPEC = importlib.util.spec_from_file_location("upstream_verify_extraction", VERIFY_PATH)
assert VERIFY_SPEC and VERIFY_SPEC.loader
UV = importlib.util.module_from_spec(VERIFY_SPEC)
VERIFY_SPEC.loader.exec_module(UV)


def archive_with(*members):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for member, data in members:
            info = tarfile.TarInfo(member)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    buf.seek(0)
    return buf


def without_filter_signature(*args, **kwargs):
    return inspect.Signature(parameters=[inspect.Parameter("destination", inspect.Parameter.POSITIONAL_ONLY)])


class BuildPatchPathTests(unittest.TestCase):
    def test_desktop_build_uses_single_temporary_upstream_tree(self):
        workflow = (ROOT / ".github/workflows/build_desktop_prepare.yaml").read_text()
        self.assertIn("scripts/upstream/build_webapp.py", workflow)
        self.assertNotIn("python3 scripts/upstream/apply_patches.py --root .", workflow)

    def test_repository_does_not_track_apps_web(self):
        self.assertFalse((ROOT / "apps/web").exists())
        self.assertFalse(subprocess.check_output(["git", "ls-files", "apps/web"], cwd=ROOT, text=True).strip())

    def test_patch_series_keeps_feedback_then_reserves_theme_slots(self):
        names = [line.split()[0] for line in (ROOT / ".seventwos/patches/series").read_text().splitlines() if line.strip() and not line.startswith("#")]
        self.assertEqual(names[:8], [p.name for p in sorted((ROOT / ".seventwos/patches").glob("000[1-8]-*.patch"))])
        self.assertEqual(names[8], "0009-desktop-share-feedback.patch")
        self.assertTrue(all(not name.startswith("0010-") or "theme" in name for name in names))

    def test_extract_archive_rejects_unsafe_or_missing_root(self):
        for names in (("./file",), ("../file",), ("root/file", "root/../escape")):
            with self.subTest(names=names), tempfile.TemporaryDirectory() as temp:
                buf = io.BytesIO()
                with tarfile.open(fileobj=buf, mode="w:gz") as tar:
                    for name in names:
                        info = tarfile.TarInfo(name)
                        info.size = 0
                        tar.addfile(info, io.BytesIO())
                with tarfile.open(fileobj=io.BytesIO(buf.getvalue()), mode="r:gz") as tar:
                    with self.assertRaisesRegex(RuntimeError, "root|member path"):
                        BW.extract_archive(tar, Path(temp))

    def test_extract_archive_requires_directory_root(self):
        with tempfile.TemporaryDirectory() as temp:
            buf = io.BytesIO()
            with tarfile.open(fileobj=buf, mode="w:gz") as tar:
                info = tarfile.TarInfo("element-web")
                info.size = 0
                tar.addfile(info, io.BytesIO())
            with tarfile.open(fileobj=io.BytesIO(buf.getvalue()), mode="r:gz") as tar:
                with self.assertRaisesRegex(RuntimeError, "directory"):
                    BW.extract_archive(tar, Path(temp))

    def test_extract_archive_supports_legacy_python_signature(self):
        with tempfile.TemporaryDirectory() as temp:
            with tarfile.open(fileobj=archive_with(("root/file.txt", b"safe")), mode="r:gz") as tar:
                with mock.patch.object(BW.inspect, "signature", side_effect=without_filter_signature):
                    tree = BW.extract_archive(tar, Path(temp))
            self.assertEqual((tree / "file.txt").read_bytes(), b"safe")

    def test_verify_extract_supports_legacy_python_signature(self):
        with tempfile.TemporaryDirectory() as temp:
            with tarfile.open(fileobj=archive_with(("root/file.txt", b"safe")), mode="r:gz") as tar:
                with mock.patch.object(UV.inspect, "signature", side_effect=without_filter_signature):
                    tree = UV.extract_archive(tar, Path(temp))
            self.assertEqual((tree / "file.txt").read_bytes(), b"safe")

    def test_extract_archive_legacy_fallback_rejects_resolved_escape(self):
        with tempfile.TemporaryDirectory() as temp, tempfile.TemporaryDirectory() as outside:
            destination = Path(temp)
            (destination / "root").mkdir()
            (destination / "root/link").symlink_to(outside, target_is_directory=True)
            with tarfile.open(fileobj=archive_with(("root/link/escape.txt", b"bad")), mode="r:gz") as tar:
                with mock.patch.object(BW.inspect, "signature", side_effect=without_filter_signature):
                    with self.assertRaisesRegex(RuntimeError, "outside.*destination"):
                        BW.extract_archive(tar, destination)
            self.assertFalse((Path(outside) / "escape.txt").exists())

    def test_verify_extract_legacy_fallback_rejects_resolved_escape(self):
        with tempfile.TemporaryDirectory() as temp, tempfile.TemporaryDirectory() as outside:
            destination = Path(temp)
            (destination / "root").mkdir()
            (destination / "root/link").symlink_to(outside, target_is_directory=True)
            with tarfile.open(fileobj=archive_with(("root/link/escape.txt", b"bad")), mode="r:gz") as tar:
                with mock.patch.object(UV.inspect, "signature", side_effect=without_filter_signature):
                    with self.assertRaisesRegex(UV.VerifyError, "outside.*destination"):
                        UV.extract_archive(tar, destination)
            self.assertFalse((Path(outside) / "escape.txt").exists())

    def test_extract_archive_allows_valid_tree_with_data_filter(self):
        with tempfile.TemporaryDirectory() as temp:
            with tarfile.open(fileobj=archive_with(("root/file.txt", b"safe")), mode="r:gz") as tar:
                tree = BW.extract_archive(tar, Path(temp))
            self.assertEqual((tree / "file.txt").read_bytes(), b"safe")

    def test_verify_extract_allows_valid_tree_with_data_filter(self):
        with tempfile.TemporaryDirectory() as temp:
            with tarfile.open(fileobj=archive_with(("root/file.txt", b"safe")), mode="r:gz") as tar:
                tree = UV.extract_archive(tar, Path(temp))
            self.assertEqual((tree / "file.txt").read_bytes(), b"safe")

    def test_extract_archive_data_filter_rejects_traversal(self):
        with tempfile.TemporaryDirectory() as temp:
            with tarfile.open(fileobj=archive_with(("root/../../escape", b"bad")), mode="r:gz") as tar:
                with self.assertRaisesRegex(RuntimeError, "invalid member path"):
                    BW.extract_archive(tar, Path(temp))
            self.assertFalse((Path(temp).parent / "escape").exists())

    def test_verify_extract_data_filter_rejects_traversal(self):
        with tempfile.TemporaryDirectory() as temp:
            with tarfile.open(fileobj=archive_with(("root/../../escape", b"bad")), mode="r:gz") as tar:
                with self.assertRaisesRegex(UV.VerifyError, "invalid member path"):
                    UV.extract_archive(tar, Path(temp))
            self.assertFalse((Path(temp).parent / "escape").exists())

    def test_active_docs_and_workflows_have_no_retired_branch_refs(self):
        paths = [ROOT / "AGENTS.md", ROOT / "README.md", ROOT / "docs/upstream-intake.md"]
        paths += list((ROOT / ".github/workflows").glob("*")) + list((ROOT / ".forgejo/workflows").glob("*"))
        for path in paths:
            text = path.read_text()
            self.assertNotIn("origin/develop", text, path)
            self.assertNotIn("into `develop`", text, path)
