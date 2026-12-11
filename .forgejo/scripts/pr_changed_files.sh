#!/usr/bin/env bash
set -euo pipefail

base_sha="${1:-}"
if [[ ! "$base_sha" =~ ^[0-9a-fA-F]{40}$ ]]; then
  echo "Event base SHA is missing or invalid" >&2
  exit 1
fi

# Pin the comparison to the event, not a moving branch tip. Depth one is the
# common case; deepen both shallow lines only when their merge base is absent.
if ! git cat-file -e "${base_sha}^{commit}" 2>/dev/null; then
  git fetch --depth=1 --no-tags origin "$base_sha"
fi
for _ in 1 2 3 4; do
  if merge_base="$(git merge-base "$base_sha" HEAD 2>/dev/null)"; then
    git diff --name-only "$merge_base...HEAD"
    exit 0
  fi
  git fetch --deepen=64 --no-tags origin "$base_sha"
done

echo "Could not find merge base after shallow deepening" >&2
exit 1
