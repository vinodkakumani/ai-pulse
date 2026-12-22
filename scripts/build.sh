#!/usr/bin/env bash
# Assembles the AI Pulse extension: copies the shared core into extensions/ai-pulse/src/core
# (gitignored), then builds dist/ai-pulse-v<version>.zip from the shipped files only. Fails if the
# manifest, package.json and (in CI) the release tag disagree on the version.
# Load extensions/ai-pulse as an unpacked extension after running this; re-run it after editing src/core.
set -euo pipefail
cd "$(dirname "$0")/.."
EXT=extensions/ai-pulse

MANIFEST_VERSION=$(node -p "require('./$EXT/manifest.json').version")
PACKAGE_VERSION=$(node -p "require('./package.json').version")
if [[ "$MANIFEST_VERSION" != "$PACKAGE_VERSION" ]]; then
  echo "::error::manifest.json ($MANIFEST_VERSION) and package.json ($PACKAGE_VERSION) versions differ"; exit 1
fi
# Chrome accepts 1-4 dot-separated integers, each 0-65535, no leading zeros (no -beta suffixes).
if ! [[ "$MANIFEST_VERSION" =~ ^(0|[1-9][0-9]{0,4})(\.(0|[1-9][0-9]{0,4})){0,3}$ ]] \
   || node -e "process.exit('$MANIFEST_VERSION'.split('.').some(n => +n > 65535) ? 0 : 1)"; then
  echo "::error::manifest version '$MANIFEST_VERSION' is not a valid Chrome extension version"; exit 1
fi
if [[ -n "${EXPECTED_VERSION:-}"&& "$MANIFEST_VERSION" != "$EXPECTED_VERSION" ]]; then
  echo "::error::manifest.json is $MANIFEST_VERSION but the release is $EXPECTED_VERSION"; exit 1
fi

rm -rf "$EXT/src/core" && cp -R src/core "$EXT/src/core"
rm -rf "$EXT/src/core/tender"  # tender core ships only in Tender Scout

rm -rf dist && mkdir -p dist
ZIP="dist/ai-pulse-v${MANIFEST_VERSION}.zip"
# -X: no extra file attributes, so the same sources give the same zip
(cd "$EXT" && zip -qrX "../../$ZIP" manifest.json icons src -x '*.DS_Store')
(cd dist && sha256sum "$(basename "$ZIP")" > "$(basename "$ZIP").sha256")
echo "built $ZIP ($(wc -c < "$ZIP") bytes); load $EXT unpacked for development"
[[ -n "${GITHUB_OUTPUT:-}" ]] && echo "zip=$ZIP" >> "$GITHUB_OUTPUT"
exit 0
