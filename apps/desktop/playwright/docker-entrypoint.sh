#!/usr/bin/env bash

set -euo pipefail

readonly display="${DISPLAY:-:99}"
export DISPLAY="$display"
export XDG_RUNTIME_DIR=/tmp/runtime
mkdir -p "$XDG_RUNTIME_DIR" /tmp/runner
chmod 0700 "$XDG_RUNTIME_DIR"

cleanup() {
    if [[ -n "${xvfb_pid:-}" ]]; then
        kill "$xvfb_pid" 2>/dev/null || true
        wait "$xvfb_pid" 2>/dev/null || true
    fi
}
trap cleanup EXIT INT TERM

echo "Starting Xvfb on $DISPLAY"
Xvfb "$DISPLAY" -screen 0 1280x720x24 -nolisten tcp -ac &
xvfb_pid=$!

# Wait for Xvfb to publish its socket instead of racing Electron startup with a fixed delay.
for _ in {1..50}; do
    if xdpyinfo -display "$DISPLAY" >/dev/null 2>&1; then
        break
    fi
    if ! kill -0 "$xvfb_pid" 2>/dev/null; then
        echo "Xvfb exited before becoming ready" >&2
        exit 1
    fi
    read -r -t 0.1 _ || true
done
if ! xdpyinfo -display "$DISPLAY" >/dev/null 2>&1; then
    echo "Timed out waiting for Xvfb on $DISPLAY" >&2
    exit 1
fi

readonly -a playwright_args=("$@")
PLAYWRIGHT_HTML_OPEN=never \
PLAYWRIGHT_BLOB_OUTPUT_DIR=/tmp/playwright-blob \
PLAYWRIGHT_HTML_OUTPUT_DIR=/tmp/playwright-report \
PLAYWRIGHT_JSON_OUTPUT_NAME=/tmp/playwright-results.json \
COREPACK_ENABLE_PROJECT_SPEC=0 \
CI=1 \
ELEMENT_DESKTOP_EXECUTABLE="${ELEMENT_DESKTOP_EXECUTABLE:-./dist/linux-unpacked/seventwos-workspace-desktop}" \
    exec dbus-run-session -- pnpm --config.confirmModulesPurge=false --config.verifyDepsBeforeRun=false -C apps/desktop exec playwright test \
        --output=/tmp/playwright-test-results --reporter=line,html "${playwright_args[@]}"
