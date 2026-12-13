#!/usr/bin/env bash
# Reproducible AppImage build. Requires Node 22, python3, and network
# access so electron-builder can fetch Electron and appimagetool.
# Icon render writes build/icons, build/icon.ico, and build/icon.icns from
# the PNGs in build/brand. The ICNS file includes the 1024px ic10 image.
# electron-builder's beforePack hook (scripts/generate-icons.cjs) is the
# only place that renders them, and it renders on every packaging run.
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ ! -f package-lock.json ]]; then
  echo "package-lock.json is missing. Run npm install and commit the lockfile." >&2
  exit 1
fi

npm ci
npm run build
npx electron-builder --linux AppImage --publish never -c.publish.provider=github -c.publish.owner=jay-conquers -c.publish.repo=stream-cleric

echo
echo "AppImage:"
find release -maxdepth 1 -name 'StreamCleric-*.AppImage' -printf '  %p\n'
