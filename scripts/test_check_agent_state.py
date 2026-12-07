"""Compatibility entry point for the agent-state check regression suite."""

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.tests.test_check_agent_state import *  # noqa: F403, E402


if __name__ == "__main__":
    import unittest

    unittest.main()
