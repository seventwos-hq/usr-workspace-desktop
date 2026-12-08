import unittest

from scripts.release.verify_gitleaks import VerificationError, content_digest, verify


class GitleaksAllowlistTest(unittest.TestCase):
    def setUp(self):
        self.finding = {
            "File": "fixture.txt",
            "RuleID": "generic-api-key",
            "StartLine": 1,
            "EndLine": 1,
            "StartColumn": 1,
            "EndColumn": 20,
            "Match": "token=approved",
            "Secret": "approved",
        }
        self.allowlist = {
            "schemaVersion": 1,
            "approvedFindings": [
                {
                    **{
                        field: self.finding[field]
                        for field in ("File", "RuleID", "StartLine", "EndLine", "StartColumn", "EndColumn")
                    },
                    "contentDigest": content_digest(self.finding),
                }
            ],
        }

    def test_exact_approved_content_passes(self):
        self.assertEqual(1, verify([self.finding], self.allowlist))

    def test_same_location_with_changed_secret_fails(self):
        changed = {**self.finding, "Secret": "different"}
        with self.assertRaisesRegex(VerificationError, "approved Gitleaks content changed"):
            verify([changed], self.allowlist)


if __name__ == "__main__":
    unittest.main()
