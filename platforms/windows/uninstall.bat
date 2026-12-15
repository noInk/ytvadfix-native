@echo off
rem This Source Code Form is subject to the terms of the Mozilla Public
rem License, v. 2.0. If a copy of the MPL was not distributed with this
rem file, You can obtain one at https://mozilla.org/MPL/2.0/.
rem
rem Video and Audio Extractor Helper: removes everything install.bat wrote.
rem Other native hosts (e.g. com.add0n.node) are left alone.

setlocal EnableExtensions
set "REG=%SystemRoot%\System32\reg.exe"

for %%n in (io.github.noink.video_audio_extractor_helper) do (
  "%REG%" delete "HKCU\Software\Mozilla\NativeMessagingHosts\%%n" /f >nul 2>&1 && echo .. Removed the Firefox registry entry %%n
  "%REG%" delete "HKCU\Software\Waterfox\NativeMessagingHosts\%%n" /f >nul 2>&1 && echo .. Removed the Waterfox registry entry %%n
)

rem only the files the installer wrote, by name; the folder only if nothing else is left in it
for %%d in (Video-Audio-Extractor-Helper) do (
  if exist "%LOCALAPPDATA%\%%d" (
    for %%f in (host.js meta.json node.exe run.bat io.github.noink.video_audio_extractor_helper.json) do (
      if exist "%LOCALAPPDATA%\%%d\%%f" del /f /q "%LOCALAPPDATA%\%%d\%%f"
    )
    rmdir "%LOCALAPPDATA%\%%d" >nul 2>&1 && echo .. Removed %LOCALAPPDATA%\%%d
    if exist "%LOCALAPPDATA%\%%d" echo .. Left %LOCALAPPDATA%\%%d: it holds files the installer did not write
  )
)

echo.
echo .. Video and Audio Extractor Helper removed.
pause
