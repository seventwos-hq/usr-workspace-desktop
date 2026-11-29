"""Tests for disclosure_check. Run: python3 -m unittest discover -s .forgejo/scripts"""
import codecs
import contextlib
import io
import os
import re
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import disclosure_check as dc  # noqa: E402

GIT_ENV = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.com",
               GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.com",
               GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_SYSTEM=os.devnull)
COPILOT_TRAILER = (
    "Co-authored-by: Copilot App <223556219+Copilot"
    "@users.noreply.github.com>"
)


class CommitMessagePolicy(unittest.TestCase):
    @staticmethod
    def categories(text, commit_message=True):
        return {category for _, category in dc.find(
            text, None, commit_message=commit_message
        )}

    def test_exact_mandatory_trailer_is_allowed_in_commit_messages(self):
        self.assertEqual(set(), self.categories(COPILOT_TRAILER))

    def test_exact_trailer_is_not_allowed_outside_commit_messages(self):
        self.assertEqual(
            {"co-author-trailer", "email"},
            self.categories(COPILOT_TRAILER, commit_message=False),
        )

    def test_exact_trailer_does_not_bypass_denylist(self):
        hits = dc.find(
            COPILOT_TRAILER,
            dc.compile_terms(["Copilot"]),
            commit_message=True,
        )
        self.assertIn("denylist", {category for _, category in hits})

    def test_non_lf_separators_are_not_normalized_out_of_commit_messages(self):
        for separator in ("\r", "\v", "\f", "\x1c", "\x85", "\u2028"):
            with self.subTest(separator=repr(separator)):
                hits = dc.scan(
                    COPILOT_TRAILER + separator,
                    "commit test",
                    None,
                    commit_message=True,
                )
                self.assertTrue(
                    {"co-author-trailer", "email"}
                    <= {hit.rsplit(": ", 1)[1] for hit in hits}
                )

    def test_merge_rules_still_see_lines_after_non_lf_separators(self):
        for separator in ("\r", "\v", "\f", "\x1c", "\x85", "\u2028"):
            with self.subTest(separator=repr(separator)):
                hits = dc.scan(
                    "ordinary text" + separator + "Merge branch 'private-change'",
                    "commit test",
                    None,
                    commit_message=True,
                )
                self.assertIn(
                    "default-merge-text",
                    {hit.rsplit(": ", 1)[1] for hit in hits},
                )

    def test_near_miss_trailers_are_rejected(self):
        near_misses = (
            COPILOT_TRAILER.lower(),
            COPILOT_TRAILER + " ",
            COPILOT_TRAILER.replace("Copilot App", "Copilot Bot"),
            COPILOT_TRAILER.replace("223556219+", "223556218+"),
            COPILOT_TRAILER.replace("+Copilot", "+copilot"),
        )
        for text in near_misses:
            with self.subTest(text=text):
                self.assertTrue(
                    {"co-author-trailer", "email"} & self.categories(text)
                )

    def test_other_disclosure_patterns_remain_rejected(self):
        cases = (
            "Co-authored-by: Someone Else <someone" + "@example.com>",
            "Contact automation" + "@users.noreply.github.com",
            "Contact developer" + "@seventwos.com",
            "Merge pull request #42 from feature/private-change",
            "Merge branch 'private-change'",
            "Merge remote-tracking branch 'origin/private-change'",
        )
        for text in cases:
            with self.subTest(text=text):
                self.assertTrue(self.categories(text))

    def test_allowed_trailer_does_not_hide_other_message_hits(self):
        hits = dc.scan(
            COPILOT_TRAILER + "\nContact private" + "@example.com",
            "commit test",
            None,
            commit_message=True,
        )
        self.assertTrue(any(hit.endswith(": email") for hit in hits))


class RepoCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.old = os.getcwd()
        os.chdir(self.tmp.name)
        self.addCleanup(self.tmp.cleanup)
        self.addCleanup(os.chdir, self.old)
        self.git("init", "-q", "-b", "main")
        self.deny = dc.compile_terms(["café", "secretterm"])

    def git(self, *args):
        return subprocess.run(("git",) + args, check=True, capture_output=True, env=GIT_ENV).stdout

    def commit(self, files, message="c"):
        for name, data in files.items():
            with open(name, "wb") as f:
                f.write(data)
        self.git("add", "-A")
        self.git("commit", "-q", "-m", message)
        return self.git("rev-parse", "HEAD").decode().strip()

    def scan(self, base):
        return dc.scan_content(base, self.deny)


class CommitMessageRange(RepoCase):
    def run_check(self, base):
        with (
            contextlib.redirect_stdout(io.StringIO()) as stdout,
            contextlib.redirect_stderr(io.StringIO()),
        ):
            status = dc.main([
                "--range", base + "..HEAD",
                "--no-author-check",
            ])
        return status, stdout.getvalue()

    def test_range_allows_exact_mandatory_trailer(self):
        base = self.commit({"a.txt": b"base\n"})
        self.commit(
            {"a.txt": b"changed\n"},
            "allowed\n\n" + COPILOT_TRAILER,
        )
        self.assertEqual((0, ""), self.run_check(base))

    def test_range_still_checks_commits_after_allowed_trailer(self):
        base = self.commit({"a.txt": b"base\n"})
        self.commit(
            {"a.txt": b"allowed\n"},
            "allowed\n\n" + COPILOT_TRAILER,
        )
        self.commit(
            {"a.txt": b"blocked\n"},
            "Merge branch 'private-change'\n\n" + COPILOT_TRAILER,
        )
        status, output = self.run_check(base)
        self.assertEqual(1, status)
        self.assertIn("default-merge-text", output)


class WideContent(RepoCase):
    def test_added_utf16_file_is_flagged(self):
        base = self.commit({"a.txt": b"x\n"})
        self.commit({"w.txt": "secretterm here\n".encode("utf-16-le")})
        self.assertTrue(any("denylist" in h for h in self.scan(base)))

    def test_deletion_only_edit_is_flagged(self):
        # U+0A15 is bytes 15 0A; removing that line leaves the term standalone.
        wide = "secretterm".encode("utf-16-le")
        before = b"\x15\n" + wide
        self.commit({"w.txt": b"x\n"})
        base = self.commit({"w.txt": before})
        self.commit({"w.txt": wide})
        # the edit is a pure line deletion: no added lines in the diff
        self.assertEqual([], list(dc.added_lines(base)))
        self.assertTrue(any("denylist" in h for h in self.scan(base)))

    def test_unchanged_wide_file_not_flagged(self):
        self.commit({"w.txt": "secretterm\n".encode("utf-16-le")})
        base = self.commit({"a.txt": b"x\n"})
        self.commit({"b.txt": b"y\n"})
        self.assertEqual([], self.scan(base))

    def test_forgejo_dir_skipped(self):
        base = self.commit({"a.txt": b"x\n"})
        os.makedirs(".forgejo")
        self.commit({".forgejo/w.txt": "secretterm\n".encode("utf-16-le")})
        self.assertEqual([], self.scan(base))


class BomContent(RepoCase):
    def test_bom_prefixed_files_are_flagged(self):
        text = "secretterm here\n"
        cases = {
            "utf-8-bom": codecs.BOM_UTF8 + text.encode("utf-8"),
            "utf-16-le-bom": codecs.BOM_UTF16_LE + text.encode("utf-16-le"),
            "utf-16-be-bom": codecs.BOM_UTF16_BE + text.encode("utf-16-be"),
            "utf-32-le-bom": codecs.BOM_UTF32_LE + text.encode("utf-32-le"),
            "utf-32-be-bom": codecs.BOM_UTF32_BE + text.encode("utf-32-be"),
        }
        base = self.commit({"a.txt": b"x\n"})
        for name, data in cases.items():
            with self.subTest(name):
                self.commit({"w.txt": data})
                self.assertTrue(any("denylist" in h for h in self.scan(base)))
                self.git("reset", "-q", "--hard", base)

    def test_clean_bom_files_are_not_flagged(self):
        base = self.commit({"a.txt": b"x\n"})
        self.commit({"u16.txt": codecs.BOM_UTF16_LE + "hello\n".encode("utf-16-le"),
                     "u32.txt": codecs.BOM_UTF32_BE + "hello\n".encode("utf-32-be"),
                     "u8.txt": codecs.BOM_UTF8 + b"hello\n"})
        self.assertEqual([], self.scan(base))


class NonUtf8Names(RepoCase):
    def test_non_utf8_filename_is_still_scanned(self):
        base = self.commit({"a.txt": b"x\n"})
        name = b"caf\xff.txt"
        with open(name, "wb") as f:
            f.write("café\n".encode("utf-16-le"))
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "c")
        self.assertTrue(any("denylist" in h for h in self.scan(base)))

    def test_quoted_non_utf8_path_roundtrips(self):
        self.assertEqual("caf\udcff.txt", dc.unquote_path('"caf\\377.txt"'))

    def test_lookup_failure_is_input_error(self):
        self.commit({"a.txt": b"x\n"})
        with self.assertRaises(dc.InputError):
            dc.blob_at_head(b"does-not-exist")

    def test_oversize_blob_fails_closed(self):
        self.commit({"a.txt": b"x\n"})
        self.commit({"secretname.bin": b"y" * 64})
        old = dc.MAX_BLOB_BYTES
        dc.MAX_BLOB_BYTES = 32
        self.addCleanup(setattr, dc, "MAX_BLOB_BYTES", old)
        with self.assertRaises(dc.InputError) as cm:
            dc.blob_at_head(b"secretname.bin", 7)
        msg = str(cm.exception)
        self.assertIn("#7", msg)
        self.assertNotIn("secretname", msg)


if __name__ == "__main__":
    unittest.main()
