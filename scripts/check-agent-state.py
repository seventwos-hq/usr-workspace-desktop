#!/usr/bin/env python3
"""Ensure repository-local working state is neither tracked nor tracked again."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PROTECTED_PATHS = (".agent/", ".agent/state.md")


def run_git(*args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *args],
        cwd=ROOT,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=check,
    )


def main() -> int:
    try:
        tracked = run_git("ls-files", "--", ".agent").stdout.splitlines()
        if tracked:
            print("Tracked working-state paths are forbidden:", file=sys.stderr)
            print("\n".join(f"  {path}" for path in tracked), file=sys.stderr)
            return 1

        for path in PROTECTED_PATHS:
            ignored = run_git("check-ignore", "-v", "--", path, check=False)
            source = ignored.stdout.split(":", 2)
            if (
                ignored.returncode != 0
                or len(source) != 3
                or not all(source)
                or Path(source[0]) != Path(".gitignore")
            ):
                print(f"{path} must be ignored by a root .gitignore rule", file=sys.stderr)
                return 1
    except (OSError, subprocess.CalledProcessError) as error:
        detail = error.stderr.strip() if isinstance(error, subprocess.CalledProcessError) and error.stderr else str(error)
        print(f"Unable to verify repository-local working state: {detail}", file=sys.stderr)
        return 1

    print("Repository-local working state is untracked and ignored.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
