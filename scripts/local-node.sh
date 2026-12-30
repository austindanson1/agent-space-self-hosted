#!/bin/sh
# Optional project-local Node for a source install. Never change the system or shell startup files.
set -eu
umask 077
die() { printf '%s\n' "$*" >&2; exit 1; }
[ "$#" -eq 0 ] || die 'Usage: sh scripts/local-node.sh'
[ -f package-lock.json ] && [ -f scripts/build.mjs ] || die 'Run this from the Agent Space source directory.'
[ ! -L .local ] && [ ! -L .local/node ] && [ ! -e .local/node ] ||
  die 'A local runtime or link already exists. Check .local/node before continuing.'
version=v24.24.0
# Pinned from the signed SHASUMS256.txt in the official release directory.
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) platform=darwin-arm64; sha=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14 ;;
  Darwin-x86_64) platform=darwin-x64; sha=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272 ;;
  Linux-arm64|Linux-aarch64) platform=linux-arm64; sha=b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8 ;;
  Linux-x86_64) platform=linux-x64; sha=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937 ;;
  *) die 'Install Node.js 24.10 or newer and npm for this platform first.' ;;
esac
mkdir -p .local
stage=$(mktemp -d .local/download.XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
trap 'exit 130' INT TERM HUP
printf 'Getting Node.js %s for %s from nodejs.org…\n' "$version" "$platform"
curl -qfsS --proto '=https' --connect-timeout 15 --max-time 240 \
  "https://nodejs.org/dist/$version/node-$version-$platform.tar.gz" -o "$stage/node.tar.gz"
if command -v sha256sum >/dev/null; then
  digest=$(sha256sum "$stage/node.tar.gz")
elif command -v shasum >/dev/null; then
  digest=$(shasum -a 256 "$stage/node.tar.gz")
else
  die 'Install sha256sum or shasum to verify the runtime.'
fi
[ "${digest%% *}" = "$sha" ] || die 'Node.js download failed verification. Nothing was installed.'
mkdir "$stage/node"
tar -xzf "$stage/node.tar.gz" -C "$stage/node" --strip-components=1
[ "$("$stage/node/bin/node" -v)" = "$version" ] || die 'This runtime cannot run on this computer.'
mkdir .local/node
mv "$stage/node/"* .local/node/
printf 'Verified Node.js %s in .local/node.\n' "$version"
