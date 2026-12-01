from pathlib import Path
import subprocess
import io
import tarfile
import tempfile
import importlib.util
import unittest

ROOT = Path(__file__).resolve().parents[2]

MODULE_PATH = ROOT / "scripts/upstream/build_webapp.py"
SPEC = importlib.util.spec_from_file_location("build_webapp", MODULE_PATH)
assert SPEC and SPEC.loader
BW = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(BW)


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

    def test_active_docs_and_workflows_have_no_retired_branch_refs(self):
        paths = [ROOT / "AGENTS.md", ROOT / "README.md", ROOT / "docs/upstream-intake.md"]
        paths += list((ROOT / ".github/workflows").glob("*")) + list((ROOT / ".forgejo/workflows").glob("*"))
        for path in paths:
            text = path.read_text()
            self.assertNotIn("origin/develop", text, path)
            self.assertNotIn("into `develop`", text, path)
