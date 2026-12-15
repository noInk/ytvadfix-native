#!/bin/sh
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
#
# Video and Audio Extractor Helper: removes everything install.sh wrote (Linux and macOS).
# Other native hosts (e.g. com.add0n.node) are left alone.

set -u

CFG="${XDG_CONFIG_HOME:-$HOME/.config}"

NAMES="io.github.noink.video_audio_extractor_helper"
DIRS="Video-Audio-Extractor-Helper"

if [ "$(uname -s)" = "Darwin" ]; then
  BASE="$HOME/Library/Application Support"
  set -- \
    "$BASE/Mozilla/NativeMessagingHosts" \
    "$BASE/Waterfox/NativeMessagingHosts" \
    "$BASE/LibreWolf/NativeMessagingHosts"
else
  BASE="${XDG_DATA_HOME:-$HOME/.local/share}"
  set -- \
    "$HOME/.mozilla/native-messaging-hosts" \
    "$CFG/mozilla/native-messaging-hosts" \
    "$HOME/.waterfox/native-messaging-hosts" \
    "$HOME/.librewolf/native-messaging-hosts" \
    "$HOME/.var/app/org.mozilla.firefox/.mozilla/native-messaging-hosts" \
    "$HOME/.var/app/org.mozilla.firefox/config/mozilla/native-messaging-hosts" \
    "$HOME/.var/app/io.gitlab.librewolf-community/.librewolf/native-messaging-hosts"
fi

for d in "$@"; do
  for n in $NAMES; do
    for f in "$d/$n.json" "$d/$n.sh"; do
      if [ -e "$f" ]; then
        rm -f "$f" && echo " -> removed $f"
      fi
    done
  done
done

# only the files the installer wrote, by name; the folder only if nothing else is left in it
for dn in $DIRS; do
  HOST_DIR="$BASE/$dn"
  [ -d "$HOST_DIR" ] || continue
  for f in host.js meta.json node run.sh; do
    rm -f "$HOST_DIR/$f"
  done
  for n in $NAMES; do
    rm -f "$HOST_DIR/$n.json"
  done
  if rmdir "$HOST_DIR" 2>/dev/null; then
    echo " -> removed $HOST_DIR"
  else
    echo " -> left $HOST_DIR: it holds files the installer did not write"
  fi
done

echo "Video and Audio Extractor Helper removed."
