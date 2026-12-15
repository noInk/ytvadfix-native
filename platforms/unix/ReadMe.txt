Video and Audio Extractor Helper - Linux and macOS

Lets the Firefox add-on "Video and Audio Extractor for YouTube" run FFmpeg
and join large downloads. It answers only that add-on
({0db10920-c0eb-4351-9011-72d858fb35c2}).

Install
  1. Extract this ZIP file into a folder.
  2. Open a terminal in that folder and run: ./install.sh   (no root needed)
  3. Restart Firefox, then click "Check Connection" in the add-on.

If Node.js 22 or newer is installed it is used; otherwise install.sh
downloads the portable Node.js listed in app/node-sha256.txt from nodejs.org
and installs only if its SHA-256 matches.

Files go to ~/.local/share/Video-Audio-Extractor-Helper (Linux) or
~/Library/Application Support/Video-Audio-Extractor-Helper (macOS); the manifest
io.github.noink.video_audio_extractor_helper.json goes to Firefox's native-messaging-hosts
folders (and Waterfox, LibreWolf, Firefox/LibreWolf Flatpak when present).

Flatpak Firefox also needs:
  flatpak override --user --talk-name=org.freedesktop.Flatpak org.mozilla.firefox

Uninstall
  ./uninstall.sh

Source and license (MPL 2.0): https://github.com/noInk/YTVADFIX-native
