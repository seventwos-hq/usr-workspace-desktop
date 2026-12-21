import importlib.util
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / ".forgejo/scripts/disclosure_check.py"
spec = importlib.util.spec_from_file_location("disclosure_check", SCRIPT)
module = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(module)


def args(branch):
    return SimpleNamespace(title=None, body=None, body_file=None, branch=branch, range=None,
                           refs=None, text_file=None, content=None, content_warn=False,
                           no_author_check=False)


def test_card_id_prefix_does_not_trigger_base64_scan():
    assert module.collect(args("card/1917816036212606634-delivery-debt-wins")) == [("branch", "delivery-debt-wins")]


def test_non_card_branch_is_scanned_whole():
    assert module.collect(args("feat/delivery-debt-wins")) == [("branch", "feat/delivery-debt-wins")]


def test_card_branch_prefix_is_normalized_before_scan():
    workflow = (ROOT / ".forgejo/workflows/disclosure.yml").read_text(encoding="utf-8")
    assert "PR_BRANCH_NORMALIZED=" in workflow
    assert "sed -E -e 's#^card/(job-[0-9a-f]+|[0-9]+)-##' -e 's#[-_/]# #g'" in workflow


def test_job_card_branch_prefix_is_normalized_before_scan():
    import subprocess
    workflow = (ROOT / ".forgejo/workflows/disclosure.yml").read_text(encoding="utf-8")
    line = next(l.strip() for l in workflow.splitlines() if "PR_BRANCH_NORMALIZED=" in l)
    branch = "card/job-0123456789abcdef0123456789abcdef-delivery-debt-wins"
    normalized = subprocess.check_output(
        ["bash", "-c", f'{line}; printf %s "$PR_BRANCH_NORMALIZED"'],
        env={"PATH": "/usr/bin:/bin", "PR_BRANCH": branch},
        text=True,
    )
    assert normalized == "delivery debt wins"
    assert module.scan(normalized, "branch", None) == []


def test_numeric_card_branch_prefix_is_normalized_before_scan():
    branch = "card/1917816036212606634-delivery-debt-wins"
    normalized = branch.replace("card/1917816036212606634-", "", 1)
    normalized = normalized.replace("-", " ").replace("_", " ").replace("/", " ")
    assert module.scan(normalized, "branch", None) == []


def test_card_branch_slug_separators_prevent_long_base64_false_positive():
    branch = "1930682694019056926-dependabot-desktop-remediation"
    normalized = branch.split("-", 1)[1].replace("-", " ").replace("_", " ").replace("/", " ")
    assert module.scan(normalized, "branch", None) == []


def test_pr_workflows_verify_explicit_pull_request_head():
    disclosure = (ROOT / ".forgejo/workflows/disclosure.yml").read_text(encoding="utf-8")
    upstream = (ROOT / ".forgejo/workflows/upstream-verify.yml").read_text(encoding="utf-8")
    assert "HEAD_SHA: ${{ github.event.pull_request.head.sha }}" in disclosure
    assert "PR_BASE: ${{ github.base_ref || 'main' }}" in disclosure
    assert '[ -n "$HEAD_SHA" ]' in disclosure
    assert 'git checkout --force --detach "$HEAD_SHA"' in disclosure
    assert '--range "origin/${PR_BASE}..$HEAD_SHA"' in disclosure
    assert '[ -n "$HEAD_SHA" ]' in upstream
    assert '--head "$HEAD_SHA"' in upstream
