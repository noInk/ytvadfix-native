#!/bin/sh
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
#
# Video and Audio Extractor Helper: installer for Linux and macOS (no root needed).
#
# 1. uses the system Node.js when it is NODE_MIN or newer;
# 2. otherwise downloads the portable Node.js pinned in app/node-sha256.txt
#    from nodejs.org and checks its SHA-256 against that file. No pinned
#    checksum, no way to compute one, or a mismatch: it stops (fail closed);
# 3. app/install.js copies the host and writes the Firefox manifests.
#
# Options are passed on to install.js (--dry-run).

set -eu

NODE_MIN=22
NODE_DIST="https://nodejs.org/dist"

DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
APP="$DIR/app"
PINS="$APP/node-sha256.txt"

say() { printf '%s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

[ -f "$APP/install.js" ] || die "extract the archive first, then run ./install.sh from the extracted folder"

manual() {
  cat >&2 <<EOF
Install Node.js $NODE_MIN or newer, then run ./install.sh again:
  macOS    brew install node
  Debian   sudo apt install nodejs
  Fedora   sudo dnf install nodejs
  Arch     sudo pacman -S nodejs
  or       https://nodejs.org/
EOF
  exit 1
}

if command -v node >/dev/null 2>&1 &&
  node -e "process.exit(+process.versions.node.split('.')[0] >= $NODE_MIN ? 0 : 1)" >/dev/null 2>&1; then
  say " -> Using the system Node.js $(node -v) ($(command -v node))"
  exec node "$APP/install.js" "$@"
fi

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) SUFFIX="-linux-x64.tar.gz" ;;
  Linux-aarch64|Linux-arm64) SUFFIX="-linux-arm64.tar.gz" ;;
  Darwin-x86_64) SUFFIX="-darwin-x64.tar.gz" ;;
  Darwin-arm64) SUFFIX="-darwin-arm64.tar.gz" ;;
  *) say "No portable Node.js for $(uname -s) $(uname -m)."; manual ;;
esac

# "<sha256>  node-vX.Y.Z<suffix>"
LINE=$(grep -E "^[0-9a-f]{64}  node-v[0-9.]+${SUFFIX}\$" "$PINS" 2>/dev/null | head -n 1 || true)
[ -n "$LINE" ] || { say "No pinned checksum for a portable Node.js (*${SUFFIX})."; manual; }
EXPECTED=${LINE%% *}
NAME=${LINE##* }
VERSION=$(printf '%s' "$NAME" | sed -E 's/^node-(v[0-9.]+)-.*$/\1/')

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1
  elif command -v openssl >/dev/null 2>&1; then openssl dgst -sha256 -r "$1" | cut -d' ' -f1
  else return 1
  fi
}

fetch() { # url file
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --proto '=https' --tlsv1.2 --retry 3 --connect-timeout 15 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then
    wget -q --https-only -T 15 -t 3 -O "$2" "$1"
  else
    say "Neither curl nor wget is available."
    return 1
  fi
}

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
trap 'rm -rf "$TMP"; exit 130' INT TERM

say " -> Node.js $NODE_MIN+ not found: downloading $NAME"
fetch "$NODE_DIST/$VERSION/$NAME" "$TMP/$NAME" || { say "Download failed."; manual; }

ACTUAL=$(sha256_of "$TMP/$NAME") || die "no SHA-256 tool (sha256sum, shasum or openssl) to check the download; install Node.js yourself"
if [ "$ACTUAL" != "$EXPECTED" ]; then
  die "checksum mismatch for $NAME (expected $EXPECTED, got $ACTUAL): nothing was installed"
fi
say " -> checksum OK"

tar -xzf "$TMP/$NAME" -C "$TMP" || die "cannot extract $NAME"
NODE_BIN="$TMP/${NAME%.tar.gz}/bin/node"
"$NODE_BIN" -v >/dev/null 2>&1 || { say "The downloaded Node.js does not run on this system."; manual; }

"$NODE_BIN" "$APP/install.js" --add-node "$@"
