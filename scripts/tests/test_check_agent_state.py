import importlib.util
import io
import subprocess
import tempfile
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / "check-agent-state.py"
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
        # Fixture commits must not run the host's git hooks: this machine points
        # core.hooksPath at repository guard hooks that require the environment's own
        # author/committer identity, and they reject a synthetic fixture identity. The
        # fixture repo is throwaway, so disable hooks for it explicitly.
        subprocess.run(
            ["git", "-C", self.root, "config", "core.hooksPath", "/dev/null"],
            check=True,
        )
        subprocess.run(
            ["git", "-C", self.root, "config", "user.name", "Test Fixture"],
            check=True,
        )
        subprocess.run(
            ["git", "-C", self.root, "config", "user.email", "test@example.com"],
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

    def test_fails_closed_when_git_is_missing(self):
        stderr = io.StringIO()
        with mock.patch.object(MODULE, "run_git", side_effect=FileNotFoundError("git")):
            with redirect_stderr(stderr):
                self.assertEqual(MODULE.main(), 1)

        self.assertIn("Unable to verify repository-local working state: git", stderr.getvalue())

    def test_fails_closed_when_git_exits_nonzero(self):
        error = subprocess.CalledProcessError(2, ["git", "ls-files"], stderr="fatal")
        stderr = io.StringIO()
        with mock.patch.object(MODULE, "run_git", side_effect=error):
            with redirect_stderr(stderr):
                self.assertEqual(MODULE.main(), 1)

        self.assertIn("Unable to verify repository-local working state: fatal", stderr.getvalue())

    def test_fails_closed_when_check_ignore_output_has_two_fields(self):
        results = [
            subprocess.CompletedProcess(["git"], 0, "", ""),
            subprocess.CompletedProcess(["git"], 0, ".gitignore:/.agent/\n", ""),
        ]
        with mock.patch.object(MODULE, "run_git", side_effect=results):
            self.assertEqual(MODULE.main(), 1)

    def test_fails_closed_when_check_ignore_output_has_empty_field(self):
        results = [
            subprocess.CompletedProcess(["git"], 0, "", ""),
            subprocess.CompletedProcess(["git"], 0, ":/.agent/\n", ""),
        ]
        stderr = io.StringIO()
        with mock.patch.object(MODULE, "run_git", side_effect=results):
            with redirect_stderr(stderr):
                self.assertEqual(MODULE.main(), 1)

        self.assertIn(".agent/ must be ignored by a root .gitignore rule", stderr.getvalue())

    def test_fails_closed_when_check_ignore_output_is_malformed(self):
        results = [
            subprocess.CompletedProcess(["git"], 0, "", ""),
            subprocess.CompletedProcess(["git"], 0, "malformed output\n", ""),
        ]
        with mock.patch.object(MODULE, "run_git", side_effect=results):
            self.assertEqual(MODULE.main(), 1)


if __name__ == "__main__":
    unittest.main()
