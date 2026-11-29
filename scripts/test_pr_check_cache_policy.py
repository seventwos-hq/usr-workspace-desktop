from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def test_pr_check_caches_pnpm_store_by_lockfile() -> None:
    workflow = (ROOT / ".forgejo/workflows/pr-check.yml").read_text(encoding="utf-8")
    assert "uses: actions/cache@v4" in workflow
    assert "path: /tmp/pnpm-store" in workflow
    assert "pnpm-$" + "{{ runner.os }}-$" + "{{ hashFiles('pnpm-lock.yaml') }}" in workflow
