import importlib.util
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / ".forgejo/scripts/disclosure_check.py"
spec = importlib.util.spec_from_file_location("disclosure_check", SCRIPT)
module = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(module)

def args(branch):
    return SimpleNamespace(title=None, body=None, body_file=None, branch=branch, range=None, refs=None, text_file=None, content=None, content_warn=False, no_author_check=False)

def test_card_id_prefix_does_not_trigger_base64_scan():
    assert module.collect(args("card/1917816036212606634-delivery-debt-wins")) == [("branch", "delivery-debt-wins")]

def test_non_card_branch_is_scanned_whole():
    assert module.collect(args("feat/delivery-debt-wins")) == [("branch", "feat/delivery-debt-wins")]


def test_card_branch_prefix_is_normalized_before_scan():
    workflow = (ROOT / ".forgejo/workflows/disclosure.yml").read_text(encoding="utf-8")
    assert "PR_BRANCH_NORMALIZED=" in workflow
    assert "sed -E s#^card/[0-9]+-##" in workflow
