#!/usr/bin/env bash
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
output="${1:?usage: scan-secrets.sh STATUS_OUTPUT}"
policy="$root/.seventwos/release-compliance.json"
version="$(jq -r .secretScanner.version "$policy")"
url="$(jq -r .secretScanner.url "$policy")"
expected_sha256="$(jq -r .secretScanner.sha256 "$policy")"
baseline="$(jq -r .secretScanner.baseline "$policy")"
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
test "$("$work/gitleaks" version 2>/dev/null)" = "$version"

(
    cd "$work/source"
    "$work/gitleaks" dir . \
        --no-banner \
        --redact=100 \
        --baseline-path "$baseline" \
        --report-format json \
        --report-path "gitleaks-report.json" \
        --exit-code 1
)
test "$(jq length "$work/source/gitleaks-report.json")" = "0"

commit="$(git -C "$root" rev-parse HEAD)"
baseline_sha256="$(sha256sum "$root/$baseline" | awk '{print $1}')"
mkdir -p "$(dirname "$output")"
jq -n \
    --arg commit "$commit" \
    --arg scanner "gitleaks" \
    --arg version "$version" \
    --arg baseline "$baseline" \
    --arg baselineSha256 "$baseline_sha256" \
    '{
        schemaVersion: 1,
        commit: $commit,
        scanner: $scanner,
        version: $version,
        baseline: $baseline,
        baselineSha256: $baselineSha256,
        result: "clean"
    }' > "$output"
