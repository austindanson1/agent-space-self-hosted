#!/bin/sh
# Disposable preview. No plugin registration, account access or global installs.
set -eu
umask 077
[ "$#" -eq 0 ] || { echo 'Usage: sh scripts/try.sh' >&2; exit 1; }
temp=${TMPDIR:-/tmp}
case "$temp" in /*) ;; *) temp="$PWD/$temp" ;; esac
cd "$(dirname "$0")/.."
git --version >/dev/null || { echo 'Install Git before starting practice.' >&2; exit 1; }
work=$(mktemp -d "$temp/agent-space.XXXXXXXX")
child=
cleanup() {
  trap - INT TERM HUP
  if [ -n "$child" ]; then
    kill -TERM "$child" 2>/dev/null || :
    wait "$child" 2>/dev/null || :
  fi
  rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP
# Build only the files needed by the demo. Avoid changing an existing checkout or npm install.
mkdir -p "$work/src/plugins/agent-space" "$work/home" "$work/tmp"
cp -R package.json package-lock.json tsconfig.json scripts src relay ui macos "$work/src/"
cd "$work/src"
export HOME="$work/home" TMPDIR="$work/tmp" GIT_CONFIG_GLOBAL=/dev/null
export CODEX_HOME="$HOME/.codex" AGENT_SPACE_HOME="$HOME/inbox"
unset AGENT_SPACE_RELAY AGENT_SPACE_CODEX_BIN
export npm_config_update_notifier=false npm_config_cache="$HOME/.npm"
if ! command -v npm >/dev/null || ! node -e '
  const [major, minor] = process.versions.node.split(".").map(Number)
  process.exit(major > 24 || (major === 24 && minor >= 10) ? 0 : 1)
' 2>/dev/null; then
  sh scripts/local-node.sh
  export PATH="$PWD/.local/node/bin:$PATH"
fi
echo 'Preparing a temporary demo. Your Codex account and inbox stay untouched.'
npm ci --ignore-scripts --no-fund --no-audit --include=dev
node scripts/build.mjs
echo 'Open the Practice link below. Choose Weekday support → Allow once. Press Ctrl-C here to stop.'
node dist/cli.cjs demo &
child=$!
wait "$child"
child=
