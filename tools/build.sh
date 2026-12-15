#!/bin/sh
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
#
# Builds the release archives the add-on downloads:
#   dist/windows.zip  dist/linux.zip  dist/mac.zip  dist/SHA256SUMS
# Refuses to build without the 7 pinned Node.js checksums (tools/pin-node.sh).

set -eu

ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
DIST="$ROOT/dist"
PINS="$ROOT/src/node-sha256.txt"

n=$(grep -cE '^[0-9a-f]{64}  node-v[0-9.]+-' "$PINS" || true)
[ "$n" = 7 ] || { echo "error: src/node-sha256.txt has $n pinned archives, 7 expected; run sh tools/pin-node.sh" >&2; exit 1; }
command -v zip >/dev/null 2>&1 || { echo "error: zip is needed" >&2; exit 1; }

rm -rf "$DIST"
mkdir -p "$DIST"

app() { # destination
  mkdir -p "$1/app"
  cp "$ROOT/src/host.js" "$ROOT/src/install.js" "$ROOT/src/meta.json" "$PINS" "$1/app/"
  cp "$ROOT/LICENSE" "$ROOT/NOTICE" "$1/"
}

crlf() { # file: Windows line endings, whatever the checkout used
  sed 's/\r$//' "$1" | sed 's/$/\r/' > "$1.tmp" && mv "$1.tmp" "$1"
}

# Windows
W="$DIST/windows"
app "$W"
cp "$ROOT/platforms/windows/install.bat" "$ROOT/platforms/windows/uninstall.bat" "$ROOT/platforms/windows/ReadMe.txt" "$W/"
for f in "$W/install.bat" "$W/uninstall.bat" "$W/ReadMe.txt"; do crlf "$f"; done
(cd "$W" && zip -q -9 -r "$DIST/windows.zip" .)

# Linux and macOS (same scripts)
for os in linux mac; do
  U="$DIST/$os"
  app "$U"
  cp "$ROOT/platforms/unix/install.sh" "$ROOT/platforms/unix/uninstall.sh" "$ROOT/platforms/unix/ReadMe.txt" "$U/"
  chmod 0755 "$U/install.sh" "$U/uninstall.sh"
  (cd "$U" && zip -q -9 -r "$DIST/$os.zip" .)
done

(cd "$DIST" && rm -rf windows linux mac && sha256sum windows.zip linux.zip mac.zip > SHA256SUMS)
echo "Built:"
cat "$DIST/SHA256SUMS"
