#!/usr/bin/env python3
"""Verify Gitleaks findings against exact approved content digests."""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path
from typing import Any


class VerificationError(Exception):
    pass


def require(condition: bool, message: str) -> None:
    if not condition:
        raise VerificationError(message)


def load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def content_digest(finding: dict[str, Any]) -> str:
    match = finding.get("Match")
    secret = finding.get("Secret")
    require(isinstance(match, str) and isinstance(secret, str), "Gitleaks finding lacks Match/Secret data")
    return hashlib.sha256(match.encode() + b"\0" + secret.encode()).hexdigest()


def coordinates(finding: dict[str, Any]) -> tuple[Any, ...]:
    return tuple(
        finding.get(field)
        for field in ("File", "RuleID", "StartLine", "EndLine", "StartColumn", "EndColumn")
    )


def verify(report: Any, allowlist: Any) -> int:
    require(isinstance(report, list), "Gitleaks report must be an array")
    require(isinstance(allowlist, dict) and allowlist.get("schemaVersion") == 1, "invalid Gitleaks allowlist")
    approved = allowlist.get("approvedFindings")
    require(isinstance(approved, list), "Gitleaks allowlist findings are missing")
    approved_by_coordinates = {tuple(item.get(field) for field in ("File", "RuleID", "StartLine", "EndLine", "StartColumn", "EndColumn")): item for item in approved}
    require(len(approved_by_coordinates) == len(approved), "Gitleaks allowlist has duplicate coordinates")

    matched: set[tuple[Any, ...]] = set()
    for finding in report:
        require(isinstance(finding, dict), "Gitleaks finding is invalid")
        key = coordinates(finding)
        entry = approved_by_coordinates.get(key)
        require(entry is not None, f"unapproved Gitleaks finding: {finding.get('File')}:{finding.get('StartLine')}")
        require(content_digest(finding) == entry.get("contentDigest"), f"approved Gitleaks content changed: {finding.get('File')}:{finding.get('StartLine')}")
        matched.add(key)
    unused = set(approved_by_coordinates) - matched
    require(not unused, f"{len(unused)} Gitleaks allowlist entries no longer match")
    return len(report)


def write_allowlist(report: Any, output: Path) -> int:
    require(isinstance(report, list), "Gitleaks report must be an array")
    entries = []
    for finding in report:
        require(isinstance(finding, dict), "Gitleaks finding is invalid")
        entries.append(
            {
                **{
                    field: finding.get(field)
                    for field in ("File", "RuleID", "StartLine", "EndLine", "StartColumn", "EndColumn")
                },
                "contentDigest": content_digest(finding),
            }
        )
    entries.sort(key=lambda item: coordinates(item))
    output.write_text(
        json.dumps({"schemaVersion": 1, "approvedFindings": entries}, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    return len(entries)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report")
    parser.add_argument("allowlist")
    parser.add_argument("--write-allowlist", action="store_true")
    arguments = parser.parse_args()
    try:
        report = load_json(Path(arguments.report))
        if arguments.write_allowlist:
            count = write_allowlist(report, Path(arguments.allowlist))
            print(f"wrote {count} exact Gitleaks allowlist entries")
        else:
            count = verify(report, load_json(Path(arguments.allowlist)))
            print(f"verified {count} exact Gitleaks allowlist entries")
        return 0
    except (OSError, ValueError, VerificationError) as error:
        print(f"Gitleaks finding verification failed: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
