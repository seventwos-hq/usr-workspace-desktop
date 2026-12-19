import copy
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

MODULE_PATH = Path(__file__).with_name("validate_policy.py")
SPEC = importlib.util.spec_from_file_location("validate_policy", MODULE_PATH)
assert SPEC and SPEC.loader
VALIDATOR = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(VALIDATOR)


class ValidatePolicyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        _, cls.state, cls.evidence = VALIDATOR.validate_policy_files()

    def test_repository_policy_is_valid(self) -> None:
        VALIDATOR.validate_ledger()

    def test_ledger_evidence_binding_rejects_artifact_tampering(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            evidence_dir = root / ".seventwos/evidence/bound"
            evidence_dir.mkdir(parents=True)
            evidence_path = evidence_dir / "selection.json"
            artifact_path = evidence_dir / "capture.png"
            evidence_path.write_text('{"schemaVersion":1}', encoding="utf-8")
            artifact_path.write_bytes(b"verified")
            manifest_path = evidence_dir / "artifact-manifest.json"
            manifest_path.write_text(
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "evidenceId": "bound-selection",
                        "artifacts": [
                            {
                                "path": ".seventwos/evidence/bound/capture.png",
                                "sha256": VALIDATOR.sha256(artifact_path),
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            entry = {
                "evidenceId": "bound-selection",
                "evidencePath": ".seventwos/evidence/bound/selection.json",
                "evidenceSha256": VALIDATOR.sha256(evidence_path),
                "artifactManifestPath": ".seventwos/evidence/bound/artifact-manifest.json",
                "artifactManifestSha256": VALIDATOR.sha256(manifest_path),
            }
            with mock.patch.object(VALIDATOR, "ROOT", root), mock.patch.object(
                VALIDATOR, "POLICY_DIR", root / ".seventwos"
            ):
                VALIDATOR.validate_ledger_evidence_binding(entry)
                artifact_path.write_bytes(b"tampered")
                with self.assertRaisesRegex(VALIDATOR.ValidationError, "artifact SHA-256 mismatch"):
                    VALIDATOR.validate_ledger_evidence_binding(entry)

    def test_web_tree_without_upstream_pin_is_rejected(self) -> None:
        for kind in ("directory", "file", "dangling-symlink"):
            with self.subTest(kind=kind), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                web = root / "apps/web"
                web.parent.mkdir()
                if kind == "directory":
                    web.mkdir()
                    (web / "index.html").write_text("untrusted", encoding="utf-8")
                elif kind == "file":
                    web.write_text("untrusted", encoding="utf-8")
                else:
                    web.symlink_to(root / "missing", target_is_directory=True)
                with mock.patch.object(VALIDATOR, "ROOT", root), mock.patch.object(VALIDATOR, "POLICY_DIR", root / ".seventwos"):
                    with self.assertRaisesRegex(VALIDATOR.ValidationError, "apps/web (must be a real directory|requires an upstream pin)"):
                        VALIDATOR.validate_policy_files()

    def test_pinned_web_import_is_allowed_only_when_pin_and_state_agree(self) -> None:
        pin = {
            "repository": VALIDATOR.UPSTREAM_REPOSITORY,
            "tag": "v1.2.3",
            "url": f"{VALIDATOR.UPSTREAM_URL}/archive/refs/tags/v1.2.3.tar.gz",
            "sha256": "a" * 64,
        }
        cases = (
            ("ok", pin, "v1.2.3", None),
            ("state-mismatch", pin, "v9.9.9", "pinnedTag"),
            ("bad-url", pin | {"url": "https://example.invalid/x.tar.gz"}, "v1.2.3", "tag archive URL"),
            ("bad-repo", pin | {"repository": "someone/else"}, "v1.2.3", "pinned Element Web"),
        )
        for name, pin_value, pinned_tag, error in cases:
            with self.subTest(case=name), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                (root / "apps/web").mkdir(parents=True)
                (root / ".seventwos").mkdir()
                (root / ".seventwos/upstream-pin.json").write_text(json.dumps(pin_value), encoding="utf-8")
                (root / ".seventwos/upstream-state.json").write_text(json.dumps({"pinnedTag": pinned_tag}), encoding="utf-8")
                with mock.patch.object(VALIDATOR, "ROOT", root), mock.patch.object(VALIDATOR, "POLICY_DIR", root / ".seventwos"):
                    if error is None:
                        VALIDATOR.validate_web_import()
                    else:
                        with self.assertRaisesRegex(VALIDATOR.ValidationError, error):
                            VALIDATOR.validate_web_import()

    def test_pending_evidence_cannot_be_selected(self) -> None:
        selected = {
            "evidenceId": self.evidence["evidenceId"],
            "tag": self.evidence["candidate"]["tag"],
            "url": self.evidence["candidate"]["url"],
            "sha256": self.evidence["candidate"]["sha256"],
        }
        with mock.patch.object(
            VALIDATOR,
            "verify_selection_cryptography",
            side_effect=VALIDATOR.ValidationError("cryptographic verification failed"),
        ):
            with self.assertRaisesRegex(VALIDATOR.ValidationError, "cryptographic verification failed"):
                VALIDATOR.validate_selection(selected, self.evidence)

    def test_editable_passed_statuses_do_not_bypass_cryptography(self) -> None:
        evidence = copy.deepcopy(self.evidence)
        evidence["candidate"]["signature"]["status"] = "passed"
        evidence["candidate"]["provenance"]["status"] = "passed"
        evidence["candidate"]["rollback"] |= {"status": "passed", "knownGoodEvidenceId": "previous"}
        evidence["productIntent"]["status"] = "approved"
        for category in VALIDATOR.MANDATORY_EVIDENCE:
            evidence["evidence"][category] |= {"status": "passed", "artifacts": ["reviewed.json"]}
        selected = {
            "evidenceId": evidence["evidenceId"],
            "tag": evidence["candidate"]["tag"],
            "url": evidence["candidate"]["url"],
            "sha256": evidence["candidate"]["sha256"],
        }
        with mock.patch.object(
            VALIDATOR,
            "verify_selection_cryptography",
            side_effect=VALIDATOR.ValidationError("bad detached signature"),
        ) as verification:
            with self.assertRaisesRegex(VALIDATOR.ValidationError, "bad detached signature"):
                VALIDATOR.validate_selection(selected, evidence)
        verification.assert_called_once_with(selected, evidence)

    def test_wrong_detached_signature_identity_is_rejected(self) -> None:
        selected = self.selection_for(self.evidence)
        hashes = [
            selected["sha256"],
            self.evidence["candidate"]["signature"]["sha256"],
            VALIDATOR.TRUSTED_KEY_SHA256,
        ]
        key_details = subprocess_result(
            0,
            f"fpr:::::::::{VALIDATOR.TRUSTED_PRIMARY_FINGERPRINT}:\n"
            f"fpr:::::::::{VALIDATOR.TRUSTED_SIGNING_FINGERPRINT}:\n",
        )
        wrong_signature = subprocess_result(
            0,
            "[GNUPG:] VALIDSIG 0000000000000000000000000000000000000000 2026-09-01 1788272737 0 4 0 1 10 00 "
            f"{VALIDATOR.TRUSTED_PRIMARY_FINGERPRINT}\n",
        )
        with (
            mock.patch.object(VALIDATOR, "download"),
            mock.patch.object(VALIDATOR, "sha256", side_effect=hashes),
            mock.patch.object(
                VALIDATOR,
                "run_checked",
                side_effect=[key_details, subprocess_result(0), wrong_signature],
            ),
        ):
            with self.assertRaisesRegex(VALIDATOR.ValidationError, "pinned trusted signing key"):
                VALIDATOR.verify_selection_cryptography(selected, self.evidence)

    def test_downloaded_bundle_digest_must_match_selection(self) -> None:
        selected = self.selection_for(self.evidence)
        with (
            mock.patch.object(VALIDATOR, "download"),
            mock.patch.object(VALIDATOR, "sha256", return_value="0" * 64),
        ):
            with self.assertRaisesRegex(VALIDATOR.ValidationError, "bundle digest"):
                VALIDATOR.verify_selection_cryptography(selected, self.evidence)

    def test_verified_tag_object_must_match_recorded_provenance(self) -> None:
        selected = self.selection_for(self.evidence)
        hashes = [
            selected["sha256"],
            self.evidence["candidate"]["signature"]["sha256"],
            VALIDATOR.TRUSTED_KEY_SHA256,
        ]
        key_details = subprocess_result(
            0,
            f"fpr:::::::::{VALIDATOR.TRUSTED_PRIMARY_FINGERPRINT}:\n"
            f"fpr:::::::::{VALIDATOR.TRUSTED_SIGNING_FINGERPRINT}:\n",
        )
        valid_signature = subprocess_result(
            0,
            f"[GNUPG:] VALIDSIG {VALIDATOR.TRUSTED_SIGNING_FINGERPRINT} 2026-09-01 1788272737 0 4 0 1 10 00 "
            f"{VALIDATOR.TRUSTED_PRIMARY_FINGERPRINT}\n",
        )
        command_results = [
            key_details,
            subprocess_result(0),
            valid_signature,
            subprocess_result(0),
            subprocess_result(0),
            subprocess_result(0),
            subprocess_result(0, "b" * 40 + "\n"),
            subprocess_result(0, self.evidence["candidate"]["provenance"]["commitSha"] + "\n"),
        ]
        with (
            mock.patch.object(VALIDATOR, "download"),
            mock.patch.object(VALIDATOR, "sha256", side_effect=hashes),
            mock.patch.object(VALIDATOR, "run_checked", side_effect=command_results),
        ):
            with self.assertRaisesRegex(VALIDATOR.ValidationError, "tag object SHA"):
                VALIDATOR.verify_selection_cryptography(selected, self.evidence)

    def test_verified_tag_commit_must_match_recorded_provenance(self) -> None:
        selected = self.selection_for(self.evidence)
        hashes = [
            selected["sha256"],
            self.evidence["candidate"]["signature"]["sha256"],
            VALIDATOR.TRUSTED_KEY_SHA256,
        ]
        key_details = subprocess_result(
            0,
            f"fpr:::::::::{VALIDATOR.TRUSTED_PRIMARY_FINGERPRINT}:\n"
            f"fpr:::::::::{VALIDATOR.TRUSTED_SIGNING_FINGERPRINT}:\n",
        )
        valid_signature = subprocess_result(
            0,
            f"[GNUPG:] VALIDSIG {VALIDATOR.TRUSTED_SIGNING_FINGERPRINT} 2026-09-01 1788272737 0 4 0 1 10 00 "
            f"{VALIDATOR.TRUSTED_PRIMARY_FINGERPRINT}\n",
        )
        command_results = [
            key_details,
            subprocess_result(0),
            valid_signature,
            subprocess_result(0),
            subprocess_result(0),
            subprocess_result(0),
            subprocess_result(0, self.evidence["candidate"]["provenance"]["annotatedTagSha"] + "\n"),
            subprocess_result(0, "c" * 40 + "\n"),
        ]
        with (
            mock.patch.object(VALIDATOR, "download"),
            mock.patch.object(VALIDATOR, "sha256", side_effect=hashes),
            mock.patch.object(VALIDATOR, "run_checked", side_effect=command_results),
        ):
            with self.assertRaisesRegex(VALIDATOR.ValidationError, "tag commit SHA"):
                VALIDATOR.verify_selection_cryptography(selected, self.evidence)

    def test_moving_tag_is_rejected(self) -> None:
        evidence = copy.deepcopy(self.evidence)
        evidence["candidate"]["tag"] = "develop"
        with self.assertRaisesRegex(VALIDATOR.ValidationError, "immutable release tag"):
            VALIDATOR.validate_evidence(evidence, VALIDATOR.load_json(VALIDATOR.REQUIRED_FILES["policy"]))

    def test_patch_series_delta_requires_ledger_reconciliation(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            policy_dir = Path(directory) / ".seventwos"
            patches = policy_dir / "patches"
            patches.mkdir(parents=True)
            (patches / "series").write_text("0001-test.patch  test\n", encoding="utf-8")
            (patches / "0001-test.patch").write_bytes(b"patch")
            ledger = policy_dir / "upstream-ledger.jsonl"
            active = VALIDATOR.patch_series_digest
            evidence = copy.deepcopy(self.evidence)
            baseline = evidence["candidate"]["provenance"]["patchSeriesSha256"]
            with mock.patch.object(VALIDATOR, "POLICY_DIR", policy_dir), mock.patch.dict(
                VALIDATOR.REQUIRED_FILES, {"ledger": ledger}
            ), mock.patch.object(VALIDATOR, "patch_series_digest", side_effect=active):
                with self.assertRaisesRegex(VALIDATOR.ValidationError, "not reconciled"):
                    VALIDATOR.validate_patch_series(evidence)
                reconciled = {
                    "event": "patch-series-reconciled",
                    "evidenceId": evidence["evidenceId"],
                    "baselinePatchSeriesSha256": baseline,
                    "patchSeriesSha256": active(),
                    "result": "reviewed-and-authorized",
                }
                ledger.write_text(json.dumps(reconciled) + "\n", encoding="utf-8")
                VALIDATOR.validate_patch_series(evidence)

    def test_policy_validates_ledger_before_patch_series_reconciliation(self) -> None:
        order = []
        original = {"schemaVersion": 1}
        state = {"schemaVersion": 1, "baselineCandidateEvidence": ".seventwos/evidence/test.json"}
        path_map = {"schemaVersion": 1}
        invariants = {"schemaVersion": 1}
        with (
            mock.patch.object(VALIDATOR, "validate_web_import"),
            mock.patch.object(VALIDATOR.Path, "is_file", return_value=True),
            mock.patch.object(VALIDATOR.Path, "is_relative_to", return_value=True),
            mock.patch.object(VALIDATOR, "load_json", side_effect=[original, state, path_map, invariants, self.evidence]),
            mock.patch.object(VALIDATOR, "validate_policy_semantics"),
            mock.patch.object(VALIDATOR, "validate_evidence"),
            mock.patch.object(VALIDATOR, "validate_ledger", side_effect=lambda: order.append("ledger")),
            mock.patch.object(VALIDATOR, "validate_patch_series", side_effect=lambda evidence: order.append("patches")),
        ):
            VALIDATOR.validate_policy_files()
        self.assertEqual(order, ["ledger", "patches"])

    def test_empty_required_evidence_policy_is_rejected(self) -> None:
        policy = VALIDATOR.load_json(VALIDATOR.REQUIRED_FILES["policy"])
        state = VALIDATOR.load_json(VALIDATOR.REQUIRED_FILES["state"])
        path_map = VALIDATOR.load_json(VALIDATOR.REQUIRED_FILES["path_map"])
        invariants = VALIDATOR.load_json(VALIDATOR.REQUIRED_FILES["invariants"])
        policy["selection"]["requiredEvidence"] = []
        with self.assertRaisesRegex(VALIDATOR.ValidationError, "mandatory evidence categories"):
            VALIDATOR.validate_policy_semantics(policy, state, path_map, invariants)

    def test_weakened_protected_mapping_is_rejected(self) -> None:
        policy = VALIDATOR.load_json(VALIDATOR.REQUIRED_FILES["policy"])
        state = VALIDATOR.load_json(VALIDATOR.REQUIRED_FILES["state"])
        path_map = VALIDATOR.load_json(VALIDATOR.REQUIRED_FILES["path_map"])
        invariants = VALIDATOR.load_json(VALIDATOR.REQUIRED_FILES["invariants"])
        for mapping in path_map["mappings"]:
            if mapping.get("local") == "apps/desktop/seventwos.com/**":
                mapping["mode"] = "selective-review"
        with self.assertRaisesRegex(VALIDATOR.ValidationError, "path-map protection"):
            VALIDATOR.validate_policy_semantics(policy, state, path_map, invariants)

    def test_weakened_invariant_statement_is_rejected(self) -> None:
        policy = VALIDATOR.load_json(VALIDATOR.REQUIRED_FILES["policy"])
        state = VALIDATOR.load_json(VALIDATOR.REQUIRED_FILES["state"])
        path_map = VALIDATOR.load_json(VALIDATOR.REQUIRED_FILES["path_map"])
        invariants = VALIDATOR.load_json(VALIDATOR.REQUIRED_FILES["invariants"])
        invariants["invariants"][0]["statement"] = "apps/web may change freely."
        with self.assertRaisesRegex(VALIDATOR.ValidationError, "removed or weakened"):
            VALIDATOR.validate_policy_semantics(policy, state, path_map, invariants)

    def test_requested_bundle_requires_selection(self) -> None:
        state = copy.deepcopy(self.state)
        state.pop("selectedBundle", None)
        with self.assertRaisesRegex(VALIDATOR.ValidationError, "no upstream bundle is selected"):
            VALIDATOR.validate_requested_selection(
                self.evidence["candidate"]["url"],
                self.evidence["candidate"]["sha256"],
                state,
            )

    def test_ledger_rejects_rewritten_history(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            ledger = Path(directory) / "ledger.jsonl"
            ledger.write_text(
                json.dumps({"schemaVersion": 1, "sequence": 2, "eventId": "rewritten"}) + "\n",
                encoding="utf-8",
            )
            with mock.patch.dict(VALIDATOR.REQUIRED_FILES, {"ledger": ledger}):
                with self.assertRaisesRegex(VALIDATOR.ValidationError, "non-contiguous sequence"):
                    VALIDATOR.validate_ledger()

    def test_append_only_requires_base_ref(self) -> None:
        with self.assertRaisesRegex(VALIDATOR.ValidationError, "base ref is required"):
            VALIDATOR.validate_append_only(None)

    def test_append_only_fails_closed_when_base_ledger_cannot_be_read(self) -> None:
        resolved = subprocess_result(returncode=0, stdout="a" * 40 + "\n")
        missing = subprocess_result(returncode=128, stderr="fatal: path does not exist")
        with mock.patch.object(VALIDATOR.subprocess, "run", side_effect=[resolved, missing]):
            with self.assertRaisesRegex(VALIDATOR.ValidationError, "refusing to bypass"):
                VALIDATOR.validate_append_only("base-sha")

    def test_ledger_introduction_requires_explicit_flag_and_absence_on_base(self) -> None:
        resolved = subprocess_result(returncode=0, stdout="a" * 40 + "\n")
        missing = subprocess_result(returncode=128, stderr="fatal: path does not exist")
        absent = subprocess_result(returncode=0, stdout="")
        with mock.patch.object(VALIDATOR.subprocess, "run", side_effect=[resolved, missing, absent]):
            VALIDATOR.validate_append_only("base-sha", allow_ledger_introduction=True)

    @staticmethod
    def selection_for(evidence: dict) -> dict:
        return {
            "evidenceId": evidence["evidenceId"],
            "tag": evidence["candidate"]["tag"],
            "url": evidence["candidate"]["url"],
            "sha256": evidence["candidate"]["sha256"],
        }


class DependabotScopeTests(unittest.TestCase):
    """Dependabot must not bump dependencies the upstream pin fixes in package.json.

    The root manifest is a byte-identical import of the pinned upstream bundle, checked
    by ``upstream_verify.py``. Dependencies declared there with a fixed version can only
    change when the pin is re-pinned, so a Dependabot bump for them cannot land. This
    keeps the ignore list exactly in sync with the manifest: every fixed-version
    dependency must be ignored, and catalog-backed ones must stay eligible.
    """

    @classmethod
    def setUpClass(cls) -> None:
        import yaml

        root = Path(__file__).resolve().parents[2]
        cls.manifest = json.loads((root / "package.json").read_text(encoding="utf-8"))
        cls.config = yaml.safe_load((root / ".github/dependabot.yml").read_text(encoding="utf-8"))

    @classmethod
    def fixed_version_dependencies(cls) -> set[str]:
        """Dependencies pinned to a concrete version in the manifest (not catalog:/workspace:/git)."""
        fixed: set[str] = set()
        for section in ("dependencies", "devDependencies"):
            for name, spec in (cls.manifest.get(section) or {}).items():
                spec = str(spec)
                if spec.startswith(("catalog:", "workspace:", "github:", "file:", "link:")):
                    continue
                fixed.add(name)
        return fixed

    @classmethod
    def locally_declared_dependencies(cls) -> set[str]:
        """Dependencies declared by a local workspace outside the upstream import.

        Only ``apps/web/`` and ``packages/`` are the upstream import; other workspace
        packages (``apps/desktop``, ``modules/*``) are ours, so their own Dependabot
        updates must keep flowing and a root-level ignore must not hide them.
        """
        root = Path(__file__).resolve().parents[2]
        workspace_globs = ("apps/*", "packages/*", "modules", "modules/*")
        manifests: set[Path] = set()
        for pattern in workspace_globs:
            for manifest_path in root.glob(f"{pattern}/package.json"):
                manifests.add(manifest_path)

        declared: set[str] = set()
        for manifest_path in manifests:
            relative = manifest_path.relative_to(root).as_posix()
            if relative.startswith(("apps/web/", "packages/")):
                continue
            workspace_manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            for section in ("dependencies", "devDependencies"):
                declared.update(workspace_manifest.get(section) or {})
        return declared

    def update_for(self, ecosystem: str) -> dict:
        for update in self.config["updates"]:
            if update["package-ecosystem"] == ecosystem and update["directory"] == "/":
                return update
        raise AssertionError(f"no root {ecosystem} update entry")

    def test_every_upstream_fixed_dependency_is_ignored(self) -> None:
        ignored = {entry["dependency-name"] for entry in self.update_for("npm").get("ignore", [])}
        required = self.fixed_version_dependencies() - self.locally_declared_dependencies()
        missing = required - ignored
        self.assertFalse(
            missing,
            f"upstream-pinned dependencies must be ignored by Dependabot: {sorted(missing)}",
        )

    def test_locally_shared_dependencies_stay_updateable(self) -> None:
        ignored = {entry["dependency-name"] for entry in self.update_for("npm").get("ignore", [])}
        shared = ignored & self.locally_declared_dependencies()
        self.assertFalse(
            shared,
            f"dependencies also used by a local workspace must not be ignored globally: {sorted(shared)}",
        )

    @classmethod
    def upstream_import_manifest_dependencies(cls) -> set[str]:
        """Every dependency declared by an upstream-import-only manifest.

        ``apps/web/`` and ``packages/**/package.json`` are byte-identical imports of the
        pinned release (see ``upstream_verify.py``), so their declared versions can only
        move when the pin is re-pinned. A Dependabot bump there is a guaranteed content
        mismatch, exactly like a bump in the root manifest, so each must be ignored too.
        """
        root = Path(__file__).resolve().parents[2]
        manifests = [root / "package.json"]
        manifests.extend(sorted(root.glob("packages/*/package.json")))
        declared: set[str] = set()
        for manifest_path in manifests:
            if not manifest_path.exists():
                continue
            workspace_manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            for section in ("dependencies", "devDependencies"):
                declared.update(workspace_manifest.get(section) or {})
        return declared

    def test_upstream_import_manifest_dependencies_are_ignored(self) -> None:
        ignored = {entry["dependency-name"] for entry in self.update_for("npm").get("ignore", [])}
        required = self.upstream_import_manifest_dependencies() - self.locally_declared_dependencies()
        missing = required - ignored
        self.assertFalse(
            missing,
            "dependencies declared by upstream-import-only manifests must be ignored by "
            f"Dependabot: {sorted(missing)}",
        )

    def test_ignore_list_has_no_stale_names(self) -> None:
        ignored = {entry["dependency-name"] for entry in self.update_for("npm").get("ignore", [])}
        declared = set(self.manifest.get("dependencies", {})) | set(self.manifest.get("devDependencies", {}))
        declared |= self.upstream_import_manifest_dependencies()
        stale = ignored - declared
        self.assertFalse(stale, f"ignored dependencies not present in the manifest: {sorted(stale)}")

    def test_github_actions_updates_stay_enabled(self) -> None:
        actions = self.update_for("github-actions")
        ignored = {entry["dependency-name"] for entry in actions.get("ignore", [])}
        self.assertNotIn("*", ignored, "GitHub Actions updates are not upstream-pinned")

    def test_no_apps_web_and_msa_settings_protected_divergence(self) -> None:
        root = Path(__file__).resolve().parents[2]
        self.assertFalse((root / "apps/web").exists())
        VALIDATOR.validate_web_import()
        path_map = json.loads((root / ".seventwos/upstream-path-map.json").read_text(encoding="utf-8"))
        modes = {item["local"]: item["mode"] for item in path_map["mappings"]}
        self.assertEqual(modes.get("modules/**"), "protected-divergence")
        self.assertEqual(modes.get("apps/desktop/seventwos.com/**"), "protected-divergence")
        self.assertTrue((root / "modules/msa-settings/src/index.ts").is_file())
        self.assertTrue((root / "apps/desktop/src/s2-infer-bridge.ts").is_file())


def subprocess_result(returncode: int, stdout: str = "", stderr: str = ""):
    return VALIDATOR.subprocess.CompletedProcess([], returncode, stdout, stderr)


if __name__ == "__main__":
    unittest.main()
