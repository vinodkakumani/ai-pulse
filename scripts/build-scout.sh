#!/usr/bin/env bash
# Assembles the Tender Scout extension: copies the shared core (gateway + tender) into
# extensions/tender-scout/core (gitignored), then zips dist/tender-scout-v<version>.zip.
# Load extensions/tender-scout as an unpacked extension after running this once.
set -euo pipefail
cd "$(dirname "$0")/.."
EXT=extensions/tender-scout
rm -rf "$EXT/core" && mkdir -p "$EXT/core"
cp -R src/core/gateway src/core/tender "$EXT/core/"
VERSION=$(node -p "require('./$EXT/manifest.json').version")
mkdir -p dist
ZIP="dist/tender-scout-v${VERSION}.zip"
rm -f "$ZIP"
(cd "$EXT" && zip -qrX "../../$ZIP" . -x '*.DS_Store')
echo "built $ZIP ($(wc -c < "$ZIP") bytes); load $EXT unpacked for development"
