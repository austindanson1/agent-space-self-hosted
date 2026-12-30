#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
QA=$(mktemp -d)
DEVICE=''
finish() {
  if [[ -n "$DEVICE" ]]; then
    xcrun simctl shutdown "$DEVICE" >/dev/null 2>&1 || true
    xcrun simctl delete "$DEVICE"
  fi
  rm -rf "$QA"
}
trap finish EXIT
xcodebuild -version
if ! xcodebuild -project Pocket.xcodeproj -target Pocket -sdk iphonesimulator \
    -configuration Debug ARCHS=arm64 CODE_SIGNING_ALLOWED=NO \
    CONFIGURATION_BUILD_DIR="$QA/app" OBJROOT="$QA/obj" SYMROOT="$QA/sym" \
    build >"$QA/build.log" 2>&1; then
  grep -E 'error:|failed|FAILED' "$QA/build.log" | head -18 || true
  exit 1
fi
echo "Pocket built for iOS Simulator"
if [[ "${AGENT_SPACE_PROJECT_MAC:-}" = 1 && -r "$HOME/.friends-clean-iphone" ]]; then
  SEED=$(cat "$HOME/.friends-clean-iphone")
  [[ "$SEED" =~ ^[a-fA-F0-9-]{36}$ ]]
  DEVICE=$(xcrun simctl clone "$SEED" "Pocket QA")
else
  DEVICE=$(xcrun simctl create "Pocket QA" "iPhone 17")
fi
xcrun simctl bootstatus "$DEVICE" -b >"$QA/boot.log" 2>&1 || { tail -4 "$QA/boot.log"; exit 1; }
xcrun simctl install "$DEVICE" "$QA/app/Pocket.app"
xcrun simctl launch --console "$DEVICE" dev.codexfriends.Pocket --verify-reset >"$QA/results" 2>&1 || { tail -10 "$QA/results"; exit 1; }
grep -E '^POCKET_(PASSED|FAILED)' "$QA/results" || { tail -8 "$QA/results"; exit 1; }
grep -qx 'POCKET_PASSED 6 native score checks' "$QA/results"
