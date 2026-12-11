#!/usr/bin/env python3
"""Regression coverage for golden-image PR trust boundaries."""

import pathlib
import unittest

import yaml


ROOT = pathlib.Path(__file__).resolve().parents[2]
IMAGE = "s2internalcode7f9c2a.azurecr.io/s2-ci-node-py@sha256:29cc6c3c8bfdd4c78a00db643fd0d477052b3b69fc2d0fc03d20397e89f0269b"
FORK_GUARD = (
    "github.event_name == 'pull_request' && "
    "github.event.pull_request.head.repo.full_name == github.repository"
)


def workflow() -> dict:
    return yaml.safe_load(
        (ROOT / ".forgejo/workflows/pr-check.yml").read_text(encoding="utf-8")
    )


class GoldenWorkflowSecurityTest(unittest.TestCase):
    def test_container_jobs_reject_forks_and_use_pinned_credentials(self) -> None:
        jobs = workflow()["jobs"]
        golden = [name for name, job in jobs.items() if "container" in job]
        self.assertEqual(set(golden), {"lint-and-gates", "pr-check", "semgrep"})
        for name in golden:
            with self.subTest(job=name):
                job = jobs[name]
                self.assertEqual(job["if"], FORK_GUARD)
                self.assertEqual(job["container"]["image"], IMAGE)
                self.assertEqual(
                    job["container"]["credentials"],
                    {
                        "username": "${{ vars.ACR_PULL_USERNAME }}",
                        "password": "${{ secrets.ACR_PULL_PASSWORD }}",
                    },
                )


if __name__ == "__main__":
    unittest.main()
