# Video and Audio Extractor Helper

The native messaging host of the Firefox add-on
[Video and Audio Extractor for YouTube](https://github.com/noInk/YTVADFIX). The add-on uses it to
run FFmpeg (merge video and audio, convert audio, cut a part) and to join large downloads saved in
parts.

It answers **only** that add-on (`{0db10920-c0eb-4351-9011-72d858fb35c2}`) and can do only what
the add-on needs. It replaces the general-purpose
[native-client](https://github.com/andy-portmen/native-client) by andy-portmen (`com.add0n.node`)
that the add-on used before. This project is derived from that client's version 2.0.0. See
[NOTICE](NOTICE).

- Host name: `io.github.noink.video_audio_extractor_helper`
- License: [Mozilla Public License 2.0](LICENSE)
- Runtime: Node.js 22 or newer (a portable Node.js is installed when there is none)

## Install

Download the archive for your system from the
[releases](https://github.com/noInk/YTVADFIX-native/releases) (the add-on's setup page does it for
you), extract it, then:

- **Windows**: double-click `install.bat`
- **Linux / macOS**: run `./install.sh` in a terminal

No administrator rights are needed. Restart Firefox, then click "Check Connection" on the add-on's
setup page.

If Node.js 22 or newer is on the PATH it is used. Otherwise the installer downloads the portable
Node.js listed in `app/node-sha256.txt` from nodejs.org and installs it only if its SHA-256 matches
(otherwise it stops and asks you to install Node.js yourself). Those checksums are written at
release time by `tools/pin-node.sh`, from nodejs.org's `SHASUMS256.txt` after its GPG signature
has been checked against the [Node.js release keys](https://github.com/nodejs/release-keys).

| | Host folder | Registration |
|---|---|---|
| Windows | `%LOCALAPPDATA%\Video-Audio-Extractor-Helper` | `HKCU\Software\Mozilla\NativeMessagingHosts\io.github.noink.video_audio_extractor_helper` (and Waterfox) |
| Linux | `~/.local/share/Video-Audio-Extractor-Helper` | `~/.mozilla/native-messaging-hosts/` and `~/.config/mozilla/native-messaging-hosts/` (and Waterfox, LibreWolf, Flatpak) |
| macOS | `~/Library/Application Support/Video-Audio-Extractor-Helper` | `~/Library/Application Support/Mozilla/NativeMessagingHosts/` (and Waterfox, LibreWolf) |

Flatpak Firefox must also be allowed to start programs outside its sandbox:

```sh
flatpak override --user --talk-name=org.freedesktop.Flatpak org.mozilla.firefox
```

## Uninstall

Run `uninstall.bat` (Windows) or `./uninstall.sh` (Linux, macOS). They remove only this host: its
registrations, and in its folder only the files the installer wrote, by name; the folder itself only
if nothing else is left in it. The old `com.add0n.node` client is not touched: uninstall it with its
own uninstaller if no other add-on needs it.

## What the host can do

| Command | Does |
|---|---|
| `version` | host version and name, Node.js version |
| `spec` | platform, path separator, temp folder and 5 environment variables (`HOME`, `USERPROFILE`, `LOCALAPPDATA`, `ProgramData`, `ProgramFiles`) |
| `stat` | whether an absolute path exists, is a file or a folder |
| `dir` | names in a folder that contain a given text (at most 5000) |
| `join` | appends `*.chunkNNN` files to a media file, then deletes them |
| `remove` | deletes media files (`.mp4`, `.webm`, `.m4a`, `.mkv`, `.opus`, `.mp3`…), nothing else |
| `ffmpeg` | runs an executable whose name starts with `ffmpeg` (`.exe` on Windows), without a shell, with the arguments below; returns its exit code and the last 64 KB of its output |
| `which-ffmpeg` | lists FFmpeg executables on the PATH, without running them |

Only the add-on can use it. Firefox starts the host only for the add-on IDs in its manifest, and
passes the path of the manifest and the ID of the add-on that started it as arguments: the host
checks that ID too, and answers any other with a refusal (code `-1009`).

FFmpeg runs only with arguments that read existing audio/video files and write one new one:

- `-version` alone, or
- options from a fixed list (`-loglevel`, `-ss`, `-t`, `-map`, `-c`/`-codec`, `-acodec`, `-vcodec`,
  `-b`, `-q`, `-ar`, `-ac`, `-metadata`, `-movflags`, `-f` with a plain file format…), inputs
  (`-i`) that are existing audio/video files given as absolute paths, and one output, the last
  argument, a new audio/video file in an existing folder;
- filters (`-af`, `-vf`) only from a short list that changes the sound or the picture and nothing
  else (`volume`, `loudnorm`, `atempo`, `aresample`, `afade`…, `scale`, `crop`, `fps`, `setpts`…),
  in a simple chain; no `-filter_complex`, no filters that open files or sockets or load plugins;
- no protocols or URLs, no network shares, no playlists or lists of files, no `-y`: the host adds
  `-nostdin -n` (never wait, never overwrite)
  and reads each input only as a local file of a known container format
  (`-protocol_whitelist file -format_whitelist …`).

Compared with native-client 2.0.0 it has no sandboxed scripts, no `exec`/`spawn` of other
programs, no full environment dump, no Chromium manifests and no list of other extensions.

## Development

```sh
node --test                 # tests (Node.js 22+)
sh tools/pin-node.sh        # writes src/node-sha256.txt (needs curl and gpgv)
sh tools/build.sh           # dist/windows.zip, dist/linux.zip, dist/mac.zip, dist/SHA256SUMS
```

Releases are made by hand from GitHub Actions:

- **test build**: builds the packages as a release would, without publishing anything; they are
  kept for 7 days as artifacts of that run, one per system (each holds the `<system>.zip` a release
  would publish, plus `SHA256SUMS`). Use it to try the installers before releasing.
- **release**: publishes `src/meta.json`'s version as release `vX.Y.Z` with the packages; the
  add-on's setup page downloads from the latest release.

The Node.js versions the installers may download are set in `tools/pin-node.sh`
(`MAIN` for 64-bit systems, `X86` for 32-bit Windows, whose last builds are Node.js 22).

### Releasing

1. Raise `version` in `src/meta.json` and `package.json`, add it to `CHANGES.md`, push to `main`.
2. Wait for the `ci` workflow to pass on that commit.
3. Actions > **release** > **Run workflow** (branch `main`). It checks that the version is not
   released yet and that `ci` passed, runs the tests, pins the Node.js checksums, builds the
   archives and publishes them as release `vX.Y.Z` (the tag is created on that commit). The add-on's
   setup page downloads `windows.zip`, `linux.zip` or `mac.zip` from the latest release.
