#!/usr/bin/env bash

set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
FETCHDEP="$ROOT/scripts/fetchdep.sh"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

pass=0
fail=0

fail_test() {
    printf 'not ok - %s: %s\n' "$1" "$2"
    fail=$((fail + 1))
}

run_case() {
    local name=$1
    local expected=$2
    shift 2
    local case_dir="$TMP/$name"
    local bin_dir="$case_dir/bin"
    mkdir -p "$bin_dir"

    cat >"$bin_dir/git" <<'FAKE_GIT'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >>"$FAKE_GIT_LOG"
if [[ "$1" == "clone" ]]; then
    destination=${3}
    branch=
    while (( $# > 1 )); do
        if [[ "$1" == "--branch" ]]; then
            branch=$2
            break
        fi
        shift
    done
    printf '%s\n' "$branch" >>"${FAKE_GIT_LOG}.branches"
    if [[ -n "$FAKE_GIT_SUCCESS_BRANCH" && "$branch" == "$FAKE_GIT_SUCCESS_BRANCH" ]]; then
        mkdir -p "$destination"
        exit 0
    fi
    exit 1
fi
exit 0
FAKE_GIT
    cat >"$bin_dir/curl" <<'FAKE_CURL'
#!/usr/bin/env bash
set -euo pipefail
printf '%s' "${FAKE_CURL_RESPONSE:-}"
FAKE_CURL
    chmod +x "$bin_dir/git" "$bin_dir/curl"

    : >"$case_dir/git.log"
    if (cd "$case_dir" && env \
        PATH="$bin_dir:$PATH" \
        FAKE_GIT_LOG="$case_dir/git.log" \
        FAKE_GIT_SUCCESS_BRANCH="$expected" \
        "$@" \
        "$FETCHDEP" example dependency default \
    ) >/dev/null 2>&1; then
        status=0
    else
        status=$?
    fi

    local attempts
    attempts=$(cat "$case_dir/git.log.branches" 2>/dev/null || true)
    if [[ "$status" -ne 0 ]]; then
        fail_test "$name" "expected successful clone of '$expected'; status=$status attempts='${attempts:-none}'"
    elif ! grep -Fxq "$expected" "$case_dir/git.log.branches"; then
        fail_test "$name" "expected exact clone branch '$expected'; attempts='${attempts:-none}'"
    elif grep -Eq '^refs/' "$case_dir/git.log.branches"; then
        fail_test "$name" "clone attempted with a refs/* branch; attempts='${attempts:-none}'"
    else
        printf 'ok - %s\n' "$name"
        pass=$((pass + 1))
    fi
}

run_case push_branch_ref main \
    HEAD= GITHUB_EVENT_NAME=push GITHUB_REF=refs/heads/main
run_case push_nested_branch_ref feature/test \
    HEAD= GITHUB_EVENT_NAME=push GITHUB_REF=refs/heads/feature/test
run_case pull_request_base release \
    GITHUB_EVENT_NAME=pull_request GITHUB_BASE_REF=release
run_case pull_request_head feature \
    GITHUB_EVENT_NAME=pull_request PR_NUMBER=42 \
    FAKE_CURL_RESPONSE='{"head":{"label":"fork:feature"}}'
run_case merge_queue_base develop \
    GITHUB_EVENT_NAME=merge_group \
    GITHUB_REF_NAME=gh-readonly-queue/develop/pr-123-deadbeef
run_case default_fallback default \
    GITHUB_EVENT_NAME=push GITHUB_REF=refs/tags/v1.0.0
run_case unexpected_ref_fallback default \
    GITHUB_EVENT_NAME=push GITHUB_REF=refs/other/main

printf 'PASS %d\nFAIL %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]]
