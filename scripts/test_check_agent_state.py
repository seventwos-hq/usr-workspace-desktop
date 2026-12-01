import importlib.util
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("check-agent-state.py")
SPEC = importlib.util.spec_from_file_location("check_agent_state", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(MODULE)


class AgentStateCheckTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        subprocess.run(["git", "init", "-q", self.root], check=True)
        subprocess.run(
            ["git", "-C", self.root, "config", "core.excludesFile", "__no_global_excludes__"],
            check=True,
        )
        self.original_root = MODULE.ROOT
        MODULE.ROOT = self.root

    def tearDown(self):
        MODULE.ROOT = self.original_root
        self.temp_dir.cleanup()

    def commit_all(self):
        subprocess.run(["git", "-C", self.root, "add", "-A"], check=True)
        subprocess.run(
            [
                "git",
                "-C",
                self.root,
                "-c",
                "user.name=Test",
                "-c",
                 "user.email=test@example.invalid",
                "commit",
                 "-qm",
                 "test fixture",
            ],
            check=True,
        )

    def test_succeeds_when_agent_directory_is_ignored_and_absent(self):
        (self.root / ".gitignore").write_text("/.agent/\n", encoding="utf-8")
        self.commit_all()

        self.assertFalse((self.root / ".agent").exists())
        self.assertEqual(MODULE.main(), 0)

    def test_succeeds_when_agent_directory_is_ignored_and_untracked(self):
        (self.root / ".gitignore").write_text("/.agent/\n", encoding="utf-8")
        self.commit_all()
        (self.root / ".agent").mkdir()
        (self.root / ".agent/state.md").write_text("local only\n", encoding="utf-8")

        self.assertEqual(MODULE.main(), 0)

    def test_fails_when_state_file_is_tracked(self):
        (self.root / ".agent").mkdir()
        (self.root / ".agent/state.md").write_text("tracked\n", encoding="utf-8")
        self.commit_all()
        (self.root / ".gitignore").write_text("/.agent/\n", encoding="utf-8")

        self.assertEqual(MODULE.main(), 1)

    def test_fails_when_agent_directory_is_not_ignored(self):
        (self.root / ".gitignore").write_text("/build\n", encoding="utf-8")
        self.commit_all()

        self.assertEqual(MODULE.main(), 1)


if __name__ == "__main__":
    unittest.main()
