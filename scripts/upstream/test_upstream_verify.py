import hashlib
import importlib.util
import io
import json
import os
import subprocess
import tarfile
import tempfile
import unittest
from pathlib import Path

MODULE_PATH = Path(__file__).with_name("upstream_verify.py")
SPEC = importlib.util.spec_from_file_location("upstream_verify", MODULE_PATH)
assert SPEC and SPEC.loader
UV = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(UV)

WEB = {"apps/web/package.json": b'{"version": "1.0.0"}\n', "apps/web/src/a.ts": b"export const a = 1;\n",
       "packages/shared-utils/src/b.ts": b"export const b = 1;\n"}
SUPPORT = {"package.json": b'{"scripts": {"postinstall": "node scripts/pnpm-link.ts"}}\n',
           "patches/dependency.patch": b"trusted patch\n",
           "oxlint.config.ts": (
               b"/*\nCopyright 2025 Element Creations Ltd.\n\n"
               b"SPDX-License-Identifier: AGPL-3.0-only\n"
               b"Please see LICENSE in the repository root for full details.\n*/\n\n"
               b'export default { rules: { "no-eval": "error" } };\n'
           )}

WEB_PATCH = """--- a/apps/web/src/a.ts
+++ b/apps/web/src/a.ts
@@ -1 +1 @@
-export const a = 1;
+export const a = 2;
"""


def make_tarball(files: dict) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for rel, data in files.items():
            info = tarfile.TarInfo(f"element-web-1.0.0/{rel}")
            info.size = len(data)
            info.mode = 0o644
            tar.addfile(info, io.BytesIO(data))
    return buf.getvalue()


class ImportScopeTests(unittest.TestCase):
    """The import gate must only constrain paths that are part of the upstream import."""

    mod = UV

    def test_local_only_paths_are_not_allowlist_violations(self):
        # A feature adding files under an import prefix used to flip the whole PR into
        # import mode and then flag unrelated local apps, e.g. apps/desktop.
        outside = self.mod.check_allowlist(
            [
                "packages/shared-components/src/x/New.tsx",
                "apps/desktop/src/whisper.ts",
                "apps/desktop/package.json",
            ],
            importing=False,
        )
        self.assertEqual(outside, [])

    def test_real_import_still_rejects_local_only_paths(self):
        # Negative path: once the change *is* an import, every non-allowlisted path it
        # touches must be reported, including local-only apps.
        outside = self.mod.check_allowlist(
            ["packages/x/y.ts", "apps/desktop/src/whisper.ts", "scripts/evil.py"], importing=True
        )
        self.assertEqual(outside, ["apps/desktop/src/whisper.ts", "scripts/evil.py"])
        # Allowed import prefixes and patch files never count as violations.
        self.assertEqual(
            self.mod.check_allowlist(["apps/web/src/index.ts", ".seventwos/patches/0001.patch"], importing=True), []
        )

    def test_in_import_scope_matches_prefixes_and_manifests_only(self):
        self.assertTrue(self.mod.in_import_scope("apps/web/src/a.ts"))
        self.assertTrue(self.mod.in_import_scope("packages/x/y.ts"))
        self.assertTrue(self.mod.in_import_scope("package.json"))
        self.assertTrue(self.mod.in_import_scope("oxlint.config.ts"))
        self.assertFalse(self.mod.in_import_scope("apps/desktop/package.json"))
        self.assertFalse(self.mod.in_import_scope("apps/desktop/src/ipc.ts"))
        self.assertFalse(self.mod.in_import_scope("scripts/upstream/upstream_verify.py"))
        self.assertFalse(self.mod.in_import_scope("patches/dependency.patch"))


class UpstreamVerifyTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.cwd = os.getcwd()
        os.chdir(self.tmp.name)
        self.tarball = make_tarball({**WEB, **SUPPORT, "apps/desktop/x.txt": b"ignored\n"})
        self.fetch = lambda url: self.tarball
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "user.name", "test")
        pin = {
            "repository": "element-hq/element-web",
            "tag": "v1.0.0",
            "url": "https://github.com/element-hq/element-web/archive/refs/tags/v1.0.0.tar.gz",
            "sha256": hashlib.sha256(self.tarball).hexdigest(),
        }
        self.write(".seventwos/upstream-pin.json", json.dumps(pin).encode())
        self.write(".seventwos/upstream-state.json", b"{}\n")
        self.write("README.md", b"x\n")
        self.commit("base")
        self.git("checkout", "-q", "-b", "pr")

    def tearDown(self):
        os.chdir(self.cwd)
        self.tmp.cleanup()

    def git(self, *args):
        # Hermetic fixture repositories must never run the host's git hooks: the host
        # configuration (core.hooksPath) carries repository guards such as a required
        # author/committer identity that do not apply to these throwaway repos, and a
        # hook rejection here is an environment failure, not a verification result.
        # -c overrides keep the invocation hermetic without mutating global config.
        subprocess.run(
            ["git", "-c", "core.hooksPath=/dev/null", *args],
            check=True,
            capture_output=True,
        )

    def write(self, rel, data):
        p = Path(rel)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)

    def commit(self, msg):
        self.git("add", "-A")
        self.git("commit", "-q", "-m", msg)

    def import_web(self, files=WEB, tag="v1.0.0"):
        for rel, data in {**SUPPORT, **files}.items():
            self.write(rel, data)
        self.write(".seventwos/upstream-state.json", json.dumps({"pinnedTag": tag}).encode())
        self.write(".seventwos/upstream-ledger.jsonl", b'{"tag": "%s"}\n' % tag.encode())
        self.commit("import")

    def verify(self):
        return UV.verify("main", "HEAD", fetch=self.fetch)

    def add_patches(self, patches: dict, lines=None):
        for name, body in patches.items():
            self.write(f".seventwos/patches/{name}", body.encode())
        if lines is None:
            lines = [f"{name} reason" for name in patches]
        self.write(".seventwos/patches/series", ("\n".join(lines) + "\n").encode())
        self.commit("patches")

    def test_patches_that_apply_pass_after_byte_identity(self):
        self.add_patches({"0001-a.patch": WEB_PATCH})
        result = self.verify()
        self.assertIn("no upstream import", result)
        self.assertIn("1 patches apply cleanly", result)

    def test_import_with_patches_checks_both(self):
        self.import_web()
        self.add_patches({"0001-a.patch": WEB_PATCH})
        result = self.verify()
        self.assertIn("byte-identical", result)
        self.assertIn("1 patches apply cleanly", result)

    def test_patch_that_no_longer_applies_fails(self):
        self.accept_import()
        self.add_patches({"0001-a.patch": WEB_PATCH.replace("= 1;", "= 9;", 1)})
        with self.assertRaisesRegex(UV.VerifyError, "0001-a.patch no longer applies"):
            self.verify()

    def test_patch_series_must_list_every_patch(self):
        self.accept_import()
        self.add_patches({"0001-a.patch": WEB_PATCH}, ["# empty"])
        with self.assertRaisesRegex(UV.VerifyError, "unlisted 0001-a.patch"):
            self.verify()

    def test_patch_needs_reason(self):
        self.accept_import()
        self.add_patches({"0001-a.patch": WEB_PATCH}, ["0001-a.patch"])
        with self.assertRaisesRegex(UV.VerifyError, "series line 1"):
            self.verify()

    def test_patch_outside_upstream_paths_fails(self):
        self.accept_import()
        self.add_patches({"0001-a.patch": WEB_PATCH.replace("apps/web/src/a.ts", "README.md")})
        with self.assertRaisesRegex(UV.VerifyError, "outside apps/web and packages"):
            self.verify()

    def test_patch_cannot_hide_a_modified_import(self):
        self.import_web({**WEB, "apps/web/src/a.ts": b"export const a = 2;\n"})
        self.add_patches({"0001-a.patch": WEB_PATCH})
        with self.assertRaisesRegex(UV.VerifyError, "content differs: apps/web/src/a.ts"):
            self.verify()


    def test_patch_rename_outside_upstream_paths_fails(self):
        self.accept_import()
        rename_patch = (
            "diff --git a/apps/web/src/a.ts b/README.md\n"
            "similarity index 100%\n"
            "rename from apps/web/src/a.ts\n"
            "rename to README.md\n"
        )
        self.add_patches({"0001-ren.patch": rename_patch})
        with self.assertRaisesRegex(UV.VerifyError, "outside apps/web and packages"):
            self.verify()

    def test_nested_patch_path_fails(self):
        self.accept_import()
        self.write(".seventwos/patches/sub/0001-a.patch", WEB_PATCH.encode())
        self.write(".seventwos/patches/series", b"0001-a.patch reason\n")
        self.commit("nested patch")
        with self.assertRaisesRegex(UV.VerifyError, "nested patch path not allowed"):
            self.verify()

    def test_verify_head_compatible_while_base_and_head_retain_web(self):
        self.import_web()
        result = UV.verify("main", "HEAD", fetch=self.fetch, verify_head=True)
        self.assertIn("transition head retains apps/web", result)
        self.assertIn("byte-identical", result)

    def test_verify_head_checks_imported_tree_without_import_diff(self):
        self.accept_import()
        self.write("apps/web/src/a.ts", b"export const a = 2;\n")
        self.commit("tamper imported tree")
        self.git("branch", "-f", "main", "HEAD")
        self.write("README.md", b"z\n")
        self.commit("unrelated change")
        self.assertIn("no upstream import", self.verify())
        with self.assertRaisesRegex(UV.VerifyError, "content differs: apps/web/src/a.ts"):
            UV.verify("main", "HEAD", fetch=self.fetch, verify_head=True)

    def test_root_patch_deletion_is_not_an_import(self):
        self.accept_import()
        Path("patches/dependency.patch").unlink()
        self.commit("drop obsolete dependency patch")
        self.assertIn("no upstream import", self.verify())

    def test_check_patches_verifies_archive_before_extraction(self):
        self.add_patches({"0001-a.patch": WEB_PATCH})
        calls = []
        original = UV.tarfile.open
        def fail_open(*args, **kwargs):
            calls.append(True)
            return original(*args, **kwargs)
        UV.tarfile.open = fail_open
        try:
            with self.assertRaisesRegex(UV.VerifyError, "does not match pinned"):
                UV.check_patches("HEAD", fetch=lambda url: b"tampered", pin=json.loads(Path(".seventwos/upstream-pin.json").read_text()))
            self.assertFalse(calls)
        finally:
            UV.tarfile.open = original

    def test_verify_head_accepts_absent_web_tree_and_applies_patches_to_pin(self):
        self.import_web(files={k: v for k, v in WEB.items() if not k.startswith("apps/web/")})
        self.add_patches({"0001-a.patch": WEB_PATCH})
        result = UV.verify("main", "HEAD", fetch=self.fetch, verify_head=True)
        self.assertIn("apps/web is absent", result)
        self.assertIn("1 patches apply cleanly", result)

    def test_verify_head_without_web_rejects_wrong_pinned_tag(self):
        self.import_web(files={k: v for k, v in WEB.items() if not k.startswith("apps/web/")})
        self.write(".seventwos/upstream-state.json", json.dumps({"pinnedTag": "v0.9.0"}).encode())
        self.commit("wrong pin")
        with self.assertRaisesRegex(UV.VerifyError, "pinnedTag"):
            UV.verify("main", "HEAD", fetch=self.fetch, verify_head=True)

    def test_verify_head_without_web_checks_import_allowlist(self):
        self.import_web(files={k: v for k, v in WEB.items() if not k.startswith("apps/web/")})
        self.write("apps/desktop/main.ts", b"not allowed\n")
        self.commit("outside allowlist")
        with self.assertRaisesRegex(UV.VerifyError, "apps/desktop/main.ts"):
            UV.verify("main", "HEAD", fetch=self.fetch, verify_head=True)

    def test_verify_head_allows_unrelated_changes_when_web_is_removed(self):
        self.import_web()
        self.git("branch", "-f", "main", "HEAD")
        self.git("rm", "-r", "apps/web")
        self.write("apps/desktop/main.ts", b"repository owned\n")
        self.write(
            "oxlint.config.ts",
            SUPPORT["oxlint.config.ts"].replace(b"Copyright 2025", b"Copyright 2026", 1)
            + b"        {\n"
            b'            files: ["packages/shared-components/src/core/i18n/I18nApi.ts"],\n'
            b"            rules: {\n"
            b"                // The implementation accepts a union; the overload narrows it at call sites.\n"
            b'                "typescript/no-unnecessary-type-assertion": "off",\n'
            b"            },\n"
            b"        },\n",
        )
        self.commit("remove tracked web application")
        result = UV.verify("main", "HEAD", fetch=self.fetch, verify_head=True)
        self.assertIn("apps/web is absent", result)

    def test_verify_head_rejects_extra_pinned_patch_files(self):
        self.import_web(files={k: v for k, v in WEB.items() if not k.startswith("apps/web/")})
        self.write("patches/extra.patch", b"unpinned patch\n")
        self.commit("extra pinned patch")
        with self.assertRaisesRegex(UV.VerifyError, "extra: patches/extra.patch"):
            UV.verify("main", "HEAD", fetch=self.fetch, verify_head=True)

    def test_non_import_change_passes(self):
        self.write("README.md", b"y\n")
        self.commit("docs")
        self.assertIn("no upstream import", self.verify())

    def test_verifier_changes_are_not_added_to_import_allowlist(self):
        self.import_web()
        self.write("scripts/upstream/upstream_verify.py", b"# verifier\n")
        self.write("scripts/upstream/test_upstream_verify.py", b"# tests\n")
        self.commit("bootstrap verifier")
        with self.assertRaisesRegex(UV.VerifyError, "scripts/upstream/upstream_verify.py"):
            self.verify()

    def test_exact_import_passes(self):
        self.import_web()
        self.assertIn("byte-identical", self.verify())

    def accept_import(self):
        self.import_web()
        self.assertIn("byte-identical", self.verify())
        self.git("branch", "-f", "main", "HEAD")

    def test_support_only_content_changes_after_import_fail(self):
        self.accept_import()
        for path in SUPPORT:
            with self.subTest(path=path):
                self.write(path, b"malicious\n")
                self.commit("modify support file")
                with self.assertRaisesRegex(UV.VerifyError, f"content differs: {path}"):
                    self.verify()
                self.git("reset", "--hard", "main")

    def test_support_only_deletions_after_import_fail(self):
        self.accept_import()
        for path in SUPPORT:
            if path.startswith("patches/"):
                continue
            with self.subTest(path=path):
                Path(path).unlink()
                self.commit("delete support file")
                with self.assertRaisesRegex(UV.VerifyError, f"missing: {path}"):
                    self.verify()
                self.git("reset", "--hard", "main")

    def test_support_only_mode_changes_after_import_fail(self):
        self.accept_import()
        for path in SUPPORT:
            with self.subTest(path=path):
                os.chmod(path, 0o755)
                self.commit("chmod support file")
                with self.assertRaisesRegex(UV.VerifyError, f"mode differs: {path}"):
                    self.verify()
                self.git("reset", "--hard", "main")

    def test_support_only_symlinks_after_import_fail(self):
        self.accept_import()
        for path in SUPPORT:
            with self.subTest(path=path):
                Path(path).unlink()
                os.symlink("README.md", path)
                self.commit("support symlink")
                with self.assertRaisesRegex(UV.VerifyError, f"mode differs: {path}"):
                    self.verify()
                self.git("reset", "--hard", "main")

    def test_extra_patch_after_import_fails(self):
        self.accept_import()
        self.write("patches/extra.patch", b"unverified patch\n")
        self.commit("extra patch")
        with self.assertRaisesRegex(UV.VerifyError, "extra: patches/extra.patch"):
            self.verify()

    def test_patch_root_file_after_import_fails(self):
        self.accept_import()
        Path("patches/dependency.patch").unlink()
        Path("patches").rmdir()
        self.write("patches", b"unverified\n")
        self.commit("replace patch directory")
        with self.assertRaisesRegex(UV.VerifyError, "outside the allowlist: patches"):
            self.verify()

    def test_modified_root_postinstall_fails(self):
        self.import_web({**WEB, "package.json": b'{"scripts": {"postinstall": "malicious"}}\n'})
        with self.assertRaisesRegex(UV.VerifyError, "content differs: package.json"):
            self.verify()

    def test_modified_patch_fails(self):
        self.import_web({**WEB, "patches/dependency.patch": b"malicious patch\n"})
        with self.assertRaisesRegex(UV.VerifyError, "content differs: patches/dependency.patch"):
            self.verify()

    def test_missing_support_files_fail(self):
        for path in SUPPORT:
            with self.subTest(path=path):
                self.import_web()
                Path(path).unlink()
                self.commit("delete support file")
                with self.assertRaisesRegex(UV.VerifyError, f"missing: {path}"):
                    self.verify()

    def test_extra_patch_fails(self):
        self.import_web({**WEB, "patches/extra.patch": b"unverified patch\n"})
        with self.assertRaisesRegex(UV.VerifyError, "extra: patches/extra.patch"):
            self.verify()

    def test_support_mode_changes_fail(self):
        for path in SUPPORT:
            with self.subTest(path=path):
                self.import_web()
                os.chmod(path, 0o755)
                self.commit("chmod support file")
                with self.assertRaisesRegex(UV.VerifyError, f"mode differs: {path}"):
                    self.verify()
                os.chmod(path, 0o644)

    def test_support_symlinks_fail(self):
        for path in SUPPORT:
            with self.subTest(path=path):
                self.import_web()
                Path(path).unlink()
                os.symlink("README.md", path)
                self.commit("support symlink")
                with self.assertRaisesRegex(UV.VerifyError, f"mode differs: {path}"):
                    self.verify()
                Path(path).unlink()

    def test_web_root_regular_file_fails(self):
        self.write("apps/web", b"unverified\n")
        self.commit("web file")
        with self.assertRaisesRegex(UV.VerifyError, "outside the allowlist: apps/web"):
            self.verify()

    def test_web_root_symlink_fails(self):
        Path("apps").mkdir()
        os.symlink("../README.md", "apps/web")
        self.commit("web symlink")
        with self.assertRaisesRegex(UV.VerifyError, "outside the allowlist: apps/web"):
            self.verify()

    def test_web_root_submodule_fails(self):
        self.git("update-index", "--add", "--cacheinfo", "160000",
                 UV.git("rev-parse", "HEAD").strip(), "apps/web")
        self.git("commit", "-q", "-m", "web submodule")
        with self.assertRaisesRegex(UV.VerifyError, "outside the allowlist: apps/web"):
            self.verify()

    def test_modified_file_fails(self):
        self.import_web({**WEB, "apps/web/src/a.ts": b"export const a = 2;\n"})
        with self.assertRaisesRegex(UV.VerifyError, "content differs: apps/web/src/a.ts"):
            self.verify()

    def test_extra_and_missing_files_fail(self):
        files = dict(WEB)
        del files["apps/web/src/a.ts"]
        files["apps/web/extra.ts"] = b"x"
        self.import_web(files)
        with self.assertRaisesRegex(UV.VerifyError, "missing: apps/web/src/a.ts"):
            self.verify()

    def test_modified_package_file_fails(self):
        self.import_web({**WEB, "packages/shared-utils/src/b.ts": b"export const b = 2;\n"})
        with self.assertRaisesRegex(UV.VerifyError, "content differs: packages/shared-utils/src/b.ts"):
            self.verify()

    def test_package_only_change_is_checked(self):
        self.import_web()
        self.write("packages/shared-utils/src/c.ts", b"x\n")
        self.commit("extra package file")
        with self.assertRaisesRegex(UV.VerifyError, "extra: packages/shared-utils/src/c.ts"):
            self.verify()

    def test_mode_change_fails(self):
        self.import_web()
        os.chmod("apps/web/src/a.ts", 0o755)
        self.commit("chmod")
        with self.assertRaisesRegex(UV.VerifyError, "mode differs"):
            self.verify()

    def test_path_outside_allowlist_fails(self):
        self.write("apps/desktop/main.ts", b"x")
        self.import_web()
        with self.assertRaisesRegex(UV.VerifyError, "outside the allowlist: apps/desktop/main.ts"):
            self.verify()

    def test_lint_config_change_with_import_passes(self):
        _, _, body = SUPPORT["oxlint.config.ts"].partition(b"*/\n\n")
        self.import_web({**WEB, "oxlint.config.ts": UV.LOCAL_LINT_HEADER + body})
        self.assertIn("byte-identical", self.verify())

    def test_modified_lint_config_with_import_fails(self):
        self.import_web({**WEB, "oxlint.config.ts": b"export default {};\n"})
        with self.assertRaisesRegex(UV.VerifyError, "content differs: oxlint.config.ts"):
            self.verify()

    def test_local_lint_header_only_change_after_import_passes(self):
        self.accept_import()
        _, _, body = SUPPORT["oxlint.config.ts"].partition(b"*/\n\n")
        self.write("oxlint.config.ts", UV.LOCAL_LINT_HEADER + body)
        self.commit("local lint header")
        self.assertIn("byte-identical", self.verify())

    def test_lint_header_exception_accepts_only_exact_local_i18n_override(self):
        _, _, body = SUPPORT["oxlint.config.ts"].partition(b"*/\n\n")
        body = body.replace(b"export default", b"overrides: [\n]\nexport default", 1)
        prefix = SUPPORT["oxlint.config.ts"].partition(b"*/\n\n")[0] + b"*/\n\n"
        upstream = prefix + body
        expected = {"oxlint.config.ts": ("100644", upstream)}
        block = b"        {\n            files: [\"packages/shared-components/src/core/i18n/I18nApi.ts\"],\n            rules: {\n                // The implementation accepts a union; the overload narrows it at call sites.\n                \"typescript/no-unnecessary-type-assertion\": \"off\",\n            },\n        },\n"
        local_body = body.replace(b"overrides: [\n", b"overrides: [\n" + block)
        actual = UV.LOCAL_LINT_HEADER + local_body
        self.assertEqual([], UV.compare(expected, {"oxlint.config.ts": ("100644", actual)}))
        variants = (
            block.replace(b"typescript/no-unnecessary", b"}typescript/no-unnecessary"),
            block.replace(b"files: [", b"/* injected */ files: [", 1),
            block.replace(b'\"off\"', b'\"warn\"'),
            block.replace(b'I18nApi.ts\"]', b'I18nApi.ts\", \"*.ts\"]'),
            block.replace(b"            rules: {\n", b"            execute();\n            rules: {\n"),
            block + b"        // extra\n",
        )
        for variant in variants:
            with self.subTest(variant=variant):
                changed = UV.LOCAL_LINT_HEADER + local_body.replace(block, variant)
                self.assertIn("content differs", UV.compare(expected, {"oxlint.config.ts": ("100644", changed)})[0])

    def test_lint_header_exception_rejects_injected_code_and_rule_changes(self):
        self.accept_import()
        _, _, body = SUPPORT["oxlint.config.ts"].partition(b"*/\n\n")
        contents = (
            UV.LOCAL_LINT_HEADER + b'import "malicious";\n' + body,
            UV.LOCAL_LINT_HEADER + b"export default {};\n",
            UV.LOCAL_LINT_HEADER.replace(b"Copyright", b"*/ import 'malicious'; /* Copyright") + body,
            UV.LOCAL_LINT_HEADER + UV.LOCAL_LINT_HEADER + body,
        )
        for content in contents:
            with self.subTest(content=content):
                self.write("oxlint.config.ts", content)
                self.commit("tamper lint config")
                with self.assertRaisesRegex(UV.VerifyError, "content differs: oxlint.config.ts"):
                    self.verify()
                self.git("reset", "--hard", "main")

    def test_pin_change_in_pr_is_outside_allowlist(self):
        self.write(".seventwos/upstream-pin.json", b"{}")
        self.import_web()
        with self.assertRaisesRegex(UV.VerifyError, "outside the allowlist"):
            self.verify()

    def test_wrong_pinned_tag_fails(self):
        self.import_web(tag="v0.9.0")
        with self.assertRaisesRegex(UV.VerifyError, "pinnedTag"):
            self.verify()

    def test_tarball_hash_mismatch_fails(self):
        self.import_web()
        self.fetch = lambda url: b"tampered"
        with self.assertRaisesRegex(UV.VerifyError, "does not match pinned"):
            self.verify()

    def test_missing_pin_on_base_fails_closed(self):
        self.git("checkout", "-q", "main")
        self.git("rm", "-q", ".seventwos/upstream-pin.json")
        self.commit("drop pin")
        self.git("checkout", "-q", "pr")
        with self.assertRaises(SystemExit):
            self.verify()

    def test_pin_url_must_match_tag(self):
        self.git("checkout", "-q", "main")
        pin = json.loads(Path(".seventwos/upstream-pin.json").read_text())
        pin["url"] = "https://example.invalid/x.tar.gz"
        self.write(".seventwos/upstream-pin.json", json.dumps(pin).encode())
        self.commit("bad pin")
        self.git("checkout", "-q", "pr")
        self.git("rebase", "-q", "main")
        self.write("apps/web/package.json", WEB["apps/web/package.json"])
        self.commit("web")
        with self.assertRaises(SystemExit):
            self.verify()


if __name__ == "__main__":
    unittest.main()
