"""Regression contracts for deterministic desktop native dependency linking."""

import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
PACKAGE = ROOT / "apps/desktop/package.json"
LINK = ROOT / "apps/desktop/scripts/hak/link.ts"
MACOS_WORKFLOW = ROOT / ".github/workflows/build_desktop_macos.yaml"


class DesktopReleaseNativeLinkTest(unittest.TestCase):
    def test_release_metadata_is_packager_compatible(self) -> None:
        package = json.loads(PACKAGE.read_text(encoding="utf-8"))
        # The desktop app version moves with releases; only its packaging shape is a
        # contract here. Pinning an exact version made this test fail on every bump.
        self.assertRegex(package["version"], r"^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$")
        self.assertEqual(package["author"]["email"], "dev@seventwos.app")

    def test_hak_link_does_not_resolve_workspace_dependencies(self) -> None:
        source = LINK.read_text(encoding="utf-8")
        self.assertNotIn("pnpm", source)
        self.assertNotIn("spawn(", source)
        self.assertIn("fsProm.symlink", source)
        self.assertIn("moduleOutDir", source)
        self.assertIn("moduleInfo.name", source)
        self.assertIn("Hak module output is not a directory", source)

    def test_macos_install_is_frozen_before_native_build(self) -> None:
        workflow = MACOS_WORKFLOW.read_text(encoding="utf-8")
        install = workflow.index("            - name: Install Deps")
        natives = workflow.index("            - name: Build Natives")
        install_step = workflow[install:natives]
        self.assertIn("pnpm install --frozen-lockfile --filter seventwos-workspace-desktop", install_step)
        self.assertLess(install, natives)
        self.assertIn("pnpm run build:native:universal", workflow[natives:])


if __name__ == "__main__":
    unittest.main()
