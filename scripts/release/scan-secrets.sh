#!/usr/bin/env bash
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
report_path="${1:?usage: scan-secrets.sh REPORT_PATH}"
policy="$root/release/compliance-policy.json"
version="$(jq -r '.secretScanner.version' "$policy")"
url="$(jq -r '.secretScanner.url' "$policy")"
expected_sha256="$(jq -r '.secretScanner.sha256' "$policy")"
config="$(jq -r '.secretScanner.config' "$policy")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/source"

git -C "$root" diff --quiet
git -C "$root" diff --cached --quiet
git -C "$root" archive --format=tar HEAD | tar -xf - -C "$work/source"

curl --fail --location --proto '=https' --tlsv1.2 \
    --output "$work/gitleaks.tar.gz" "$url"
printf '%s  %s\n' "$expected_sha256" "$work/gitleaks.tar.gz" | sha256sum --check
tar -xzf "$work/gitleaks.tar.gz" -C "$work" gitleaks

actual_version="$("$work/gitleaks" version 2>/dev/null)"
actual_version="${actual_version#v}"
test "$actual_version" = "$version"

mkdir -p "$(dirname "$report_path")"
"$work/gitleaks" dir "$work/source" \
    --config "$root/$config" \
    --no-banner \
    --redact=100 \
    --report-format json \
    --report-path "$work/findings.json" \
    --exit-code 1
python3 "$root/scripts/release/compliance.py" seal-secret-report \
    --raw-report "$work/findings.json" \
    --output "$report_path"