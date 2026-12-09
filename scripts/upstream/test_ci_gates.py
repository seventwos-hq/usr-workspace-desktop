import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CI_GATES = ROOT / "scripts/run_ci_gates.sh"
DESKTOP_PACKAGE = ROOT / "apps/desktop/package.json"


class CiGatesContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.gates = CI_GATES.read_text(encoding="utf-8")
        cls.package = json.loads(DESKTOP_PACKAGE.read_text(encoding="utf-8"))

    def test_upstream_unittest_discovery_is_exact(self) -> None:
        self.assertIn(
            "python3 -m unittest discover -s scripts/upstream -p 'test_*.py'",
            self.gates,
        )

    def test_desktop_vitest_invocation_is_exact(self) -> None:
        workflow = (ROOT / ".forgejo/workflows/pr-check.yml").read_text(encoding="utf-8")
        self.assertIn(
            "pnpm --filter seventwos-workspace-desktop exec vitest run",
            workflow,
        )
        self.assertNotIn(
            "pnpm --filter seventwos-workspace-desktop exec vitest run",
            self.gates,
        )

    def test_desktop_unit_script_is_included_in_nx(self) -> None:
        self.assertIn("test:unit", self.package["nx"]["includedScripts"])


if __name__ == "__main__":
    unittest.main()
