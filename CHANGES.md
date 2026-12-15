# Changes

## 1.0.0 — December 2026

First release, derived from andy-portmen/native-client 2.0.0 (see NOTICE).

- Host name `io.github.noink.video_audio_extractor_helper`, installed in the folder
  `Video-Audio-Extractor-Helper`; the manifest allows only the add-on
  `{0db10920-c0eb-4351-9011-72d858fb35c2}`.
- Fixed commands only: `version`, `spec`, `stat`, `dir`, `join`, `remove`, `ffmpeg`,
  `which-ffmpeg`. No sandboxed scripts, no `exec`/`spawn` of arbitrary programs, no `env`.
- The host checks the add-on ID that Firefox passes when it starts it, and refuses any other
  (code `-1009`); the run scripts pass Firefox's arguments on.
- FFmpeg runs only with arguments that read existing audio/video files and write one new
  audio/video file (a fixed list of options, sound and picture filters from a short list only, no
  protocols, network shares, playlists or overwriting; `-nostdin -n` and input whitelists added),
  or with `-version`.
- Firefox family only (Firefox, Waterfox, LibreWolf, Firefox/LibreWolf Flatpak).
- Installers: system Node.js 22+, otherwise a portable Node.js accepted only with a pinned,
  GPG-verified SHA-256 (Node.js 26.15.0; 22.24.0 on 32-bit Windows).
- Uninstallers: remove this host's registrations and, in its folder, only the files the installer
  wrote, by name; the folder itself only if nothing else is left in it.
