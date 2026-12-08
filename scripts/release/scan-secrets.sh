#!/usr/bin/env bash
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
output="${1:?usage: scan-secrets.sh STATUS_OUTPUT}"
policy="$root/.seventwos/release-compliance.json"
version="$(jq -r .secretScanner.version "$policy")"
url="$(jq -r .secretScanner.url "$policy")"
expected_sha256="$(jq -r .secretScanner.sha256 "$policy")"
allowlist="$(jq -r .secretScanner.allowlist "$policy")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/source"

git -C "$root" diff --quiet
git -C "$root" diff --cached --quiet
git -C "$root" -c core.autocrlf=false archive --format=tar HEAD | tar -xf - -C "$work/source"

curl --fail --location --proto '=https' --tlsv1.2 \
    --output "$work/gitleaks.tar.gz" "$url"
printf '%s  %s\n' "$expected_sha256" "$work/gitleaks.tar.gz" | sha256sum --check
tar -xzf "$work/gitleaks.tar.gz" -C "$work" gitleaks
test "$("$work/gitleaks" version 2>&1)" = "$version"

(
    cd "$work/source"
    # The raw report is private to this temporary directory. Exact values are
    # verified by digest there; no secret or report body is emitted.
    "$work/gitleaks" dir . \
        --no-banner \
        --redact=0 \
        --report-format json \
        --report-path "gitleaks-report.json" \
        --exit-code 0 > "$work/gitleaks-output.log" 2>&1
)
python3 "$root/scripts/release/verify_gitleaks.py" \
    "$work/source/gitleaks-report.json" \
    "$root/$allowlist"

commit="$(git -C "$root" rev-parse HEAD)"
allowlist_digest="$(sha256sum "$root/$allowlist" | awk '{print $1}')"
mkdir -p "$(dirname "$output")"
jq -n \
    --arg commit "$commit" \
    --arg scanner "gitleaks" \
    --arg version "$version" \
    --arg allowlist "$allowlist" \
    --arg allowlistDigest "$allowlist_digest" \
    '{
        schemaVersion: 1,
        commit: $commit,
        scanner: $scanner,
        version: $version,
        allowlist: $allowlist,
        allowlistDigest: $allowlistDigest,
        result: "clean"
    }' > "$output"
