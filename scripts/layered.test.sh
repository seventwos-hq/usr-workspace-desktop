#!/usr/bin/env bash

set -euo pipefail

repo_dir=$(cd "$(dirname "$0")/.." && pwd)
tmp_dir=$(mktemp -d)
trap 'rm -rf "$tmp_dir"' EXIT
mkdir -p "$tmp_dir/bin" "$tmp_dir/apps/web" "$tmp_dir/workspace with spaces"

export MOCK_LOG="$tmp_dir/argv.log"
cat > "$tmp_dir/bin/git" <<'EOF'
#!/usr/bin/env bash
printf 'git' >> "$MOCK_LOG"
printf '\t%s' "$@" >> "$MOCK_LOG"
printf '\n' >> "$MOCK_LOG"
EOF
cat > "$tmp_dir/bin/jq" <<'EOF'
#!/usr/bin/env bash
printf 'jq' >> "$MOCK_LOG"
printf '\t%s' "$@" >> "$MOCK_LOG"
printf '\n' >> "$MOCK_LOG"
printf '%s\n' 'github:matrix-org/matrix-js-sdk#develop'
EOF
cat > "$tmp_dir/bin/pnpm" <<'EOF'
#!/usr/bin/env bash
printf 'pnpm' >> "$MOCK_LOG"
printf '\t%s' "$@" >> "$MOCK_LOG"
printf '\n' >> "$MOCK_LOG"
if [[ "$*" == "-w root" ]]; then
    printf '%s\n' "$MOCK_WORKSPACE_ROOT"
fi
EOF
chmod +x "$tmp_dir/bin/git" "$tmp_dir/bin/jq" "$tmp_dir/bin/pnpm"

export PATH="$tmp_dir/bin:$PATH"
export MOCK_WORKSPACE_ROOT="$tmp_dir/workspace with spaces"
export JS_SDK_GITHUB_BASE_REF='-feature/ref with spaces'
printf '{}\n' > "$tmp_dir/apps/web/package.json"

cd "$repo_dir"
bash "$repo_dir/scripts/layered.sh" '--filter' 'client with spaces' '--config-dir' 'config dir'

{
    printf 'pnpm\tinstall\t--frozen-lockfile\t--filter\t%s\t--config-dir\t%s\n' 'client with spaces' 'config dir'
    printf 'pnpm\t-w\troot\n'
    printf 'jq\t-r\t.dependencies["matrix-js-sdk"]\n'
    printf 'git\tclone\thttps://github.com/matrix-org/matrix-js-sdk.git\tmatrix-js-sdk\t--branch\tdevelop\t--depth\t1\n'
    printf 'git\t-C\tmatrix-js-sdk\tlog\t-1\n'
    printf 'git\t-C\tmatrix-js-sdk\tfetch\t--depth\t1\torigin\t--\t%s\n' '-feature/ref with spaces'
    printf 'git\t-C\tmatrix-js-sdk\t-c\tadvice.detachedHead=false\tcheckout\t--\t%s\n' '-feature/ref with spaces'
    printf 'pnpm\t-C\tmatrix-js-sdk\tinstall\t--frozen-lockfile\t--ignore-scripts\n'
    printf 'pnpm\t-C\tmatrix-js-sdk\tpack\t--out\tmatrix-js-sdk.tgz\n'
    printf 'pnpm\t-C\tapps/web\tinstall\t%s/matrix-js-sdk/matrix-js-sdk.tgz\n' "$repo_dir"
} > "$tmp_dir/expected.log"

if ! diff -u "$tmp_dir/expected.log" "$MOCK_LOG"; then
    printf 'layered.sh did not preserve command arguments\n' >&2
    exit 1
fi

printf '1 focused shell test passed\n'
