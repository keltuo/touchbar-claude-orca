#!/bin/sh
# Renders docs/images (icon, cover, screenshots) with the Touchbar Claude app's own drawing code.
#
#   sh scripts/render-art.sh <touchbar-claude checkout> [orca-status-bar.png]
#
# The checkout needs the app's Orca support (Sources/Agents.swift, Orca.swift, Codex.swift). The status
# bar picture comes from Orca while an agent works:
#   orca plugin shot keltuo.touchbar-claude --status-bar --out /tmp/status-bar.png
# Only its right end (440 px) is used: check that it shows nothing private before you commit.
set -e
cd "$(dirname "$0")/.."
APP=${1:?usage: sh scripts/render-art.sh <touchbar-claude checkout> [orca-status-bar.png]}
for f in Mascot Agents Orca Commands Stats Details Codex; do
  [ -f "$APP/Sources/$f.swift" ] || { echo "render-art: $APP/Sources/$f.swift is missing (a checkout with Orca support?)" >&2; exit 1; }
done
d=$(mktemp -d "${TMPDIR:-/tmp}/render-art.XXXXXX")
trap 'rm -rf "$d"' EXIT
cp scripts/render-art.swift "$d/main.swift"   # Swift runs top-level code only from main.swift
swiftc -module-cache-path "${CLANG_MODULE_CACHE_PATH:-$d/mc}" -O -o "$d/art" "$APP/Sources/Mascot.swift" "$APP/Sources/Agents.swift" "$APP/Sources/Orca.swift" \
  "$APP/Sources/Commands.swift" "$APP/Sources/Stats.swift" "$APP/Sources/Details.swift" "$APP/Sources/Codex.swift" \
  "$d/main.swift" -framework Cocoa
mkdir -p docs/images
"$d/art" docs/images ${2:+"$2"}
