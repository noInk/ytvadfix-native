Video and Audio Extractor Helper - Windows

Lets the Firefox add-on "Video and Audio Extractor for YouTube" run FFmpeg
and join large downloads. It answers only that add-on
({0db10920-c0eb-4351-9011-72d858fb35c2}).

Install
  1. Extract this ZIP file into a folder.
  2. Double-click install.bat (no administrator rights needed).
  3. Restart Firefox, then click "Check Connection" in the add-on.

If Node.js 22 or newer is installed it is used; otherwise install.bat
downloads the portable Node.js listed in app\node-sha256.txt from nodejs.org
and installs only if its SHA-256 matches.

Files are copied to %LOCALAPPDATA%\Video-Audio-Extractor-Helper and registered under
HKCU\Software\Mozilla\NativeMessagingHosts\io.github.noink.video_audio_extractor_helper.

Uninstall
  Double-click uninstall.bat.

Source and license (MPL 2.0): https://github.com/noInk/YTVADFIX-native
