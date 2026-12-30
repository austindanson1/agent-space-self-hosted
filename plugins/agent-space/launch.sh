#!/bin/sh
set -eu
if [ -n "${AGENT_SPACE_RUNTIME:-}" ] && [ -x "$AGENT_SPACE_RUNTIME" ]; then
  exec "$AGENT_SPACE_RUNTIME" ./bridge.cjs
fi
exec node ./bridge.cjs
