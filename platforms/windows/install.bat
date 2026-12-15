@echo off
rem This Source Code Form is subject to the terms of the Mozilla Public
rem License, v. 2.0. If a copy of the MPL was not distributed with this
rem file, You can obtain one at https://mozilla.org/MPL/2.0/.
rem
rem Video and Audio Extractor Helper: installer for Windows (no administrator rights).
rem 1. uses the system Node.js when it is NODE_MIN or newer;
rem 2. otherwise downloads the portable Node.js pinned in app\node-sha256.txt
rem    from nodejs.org and checks its SHA-256 against that file. No pinned
rem    checksum or a mismatch: it stops (fail closed);
rem 3. app\install.js copies the host to %LOCALAPPDATA%\Video-Audio-Extractor-Helper and
rem    writes the HKCU registry entries of Firefox (and Waterfox).

setlocal EnableExtensions EnableDelayedExpansion

rem system tools first, so that no curl.exe or tar.exe in the PATH is used instead
set "SYS=%SystemRoot%\System32"
set "PATH=%SYS%;%SYS%\WindowsPowerShell\v1.0;%PATH%"

set "NODE_MIN=22"
set "NODE_DIST=https://nodejs.org/dist"
set "APP=%~dp0app"
set "PINS=%APP%\node-sha256.txt"
set "WORK="
set "EC=0"

if not exist "%APP%\install.js" (
  echo [ERROR] Extract the archive first, then run install.bat from the extracted folder.
  set "EC=1"
  goto :end
)

rem --- 1) system Node.js ---------------------------------------------------------

where node >nul 2>&1
if not errorlevel 1 (
  node -e "process.exit(+process.versions.node.split('.')[0]>=%NODE_MIN%?0:1)" >nul 2>&1
  if not errorlevel 1 (
    echo .. Using the system Node.js
    node "%APP%\install.js" %*
    set "EC=!errorlevel!"
    goto :end
  )
  echo .. The system Node.js is older than %NODE_MIN%: using a portable one
)

rem --- 2) portable Node.js pinned in app\node-sha256.txt ------------------------------

set "SUFFIX=-win-x64.zip"
if /i "%PROCESSOR_ARCHITECTURE%"=="ARM64" set "SUFFIX=-win-arm64.zip"
if /i "%PROCESSOR_ARCHITEW6432%"=="ARM64" set "SUFFIX=-win-arm64.zip"
if /i "%PROCESSOR_ARCHITECTURE%"=="x86" if not defined PROCESSOR_ARCHITEW6432 set "SUFFIX=-win-x86.zip"

set "EXPECTED="
set "NAME="
if exist "%PINS%" (
  for /f "tokens=1,2" %%a in ('findstr /c:"%SUFFIX%" "%PINS%"') do if not defined NAME (
    set "EXPECTED=%%a"
    set "NAME=%%b"
  )
)
if not defined NAME (
  echo .. No pinned checksum for a portable Node.js: *%SUFFIX%
  goto :manual
)
for /f "tokens=2 delims=-" %%v in ("%NAME%") do set "VERSION=%%v"
set "BASE=%NAME:~0,-4%"
set "URL=%NODE_DIST%/%VERSION%/%NAME%"

set "WORK=%TEMP%\video-audio-extractor-helper-%RANDOM%%RANDOM%"
mkdir "%WORK%" >nul 2>&1
set "ZIP=%WORK%\%NAME%"

echo .. Downloading %URL%
if exist "%SYS%\curl.exe" (
  "%SYS%\curl.exe" -fsSL --proto =https --tlsv1.2 --retry 3 --connect-timeout 15 -o "%ZIP%" "%URL%"
) else (
  powershell -NoProfile -Command "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; $ProgressPreference='SilentlyContinue'; Invoke-WebRequest -UseBasicParsing -Uri '%URL%' -OutFile '%ZIP%'"
)
if not exist "%ZIP%" (
  echo .. Download failed.
  goto :manual
)

rem --- 3) SHA-256 against the pinned value (fail closed) ------------------------------

set "ACTUAL=none"
for /f "skip=1 delims=" %%h in ('certutil -hashfile "%ZIP%" SHA256') do if "!ACTUAL!"=="none" set "ACTUAL=%%h"
set "ACTUAL=!ACTUAL: =!"
if /i not "!ACTUAL!"=="%EXPECTED%" (
  echo .. CHECKSUM MISMATCH for %NAME%: nothing was installed.
  echo    expected: %EXPECTED%
  echo    actual:   !ACTUAL!
  set "EC=3"
  goto :cleanup
)
echo .. Checksum OK

rem --- 4) extract and install ------------------------------------------------------------

if exist "%SYS%\tar.exe" (
  "%SYS%\tar.exe" -xf "%ZIP%" -C "%WORK%"
) else (
  powershell -NoProfile -Command "Expand-Archive -LiteralPath '%ZIP%' -DestinationPath '%WORK%' -Force"
)
if not exist "%WORK%\%BASE%\node.exe" (
  echo .. The downloaded Node.js could not be extracted.
  set "EC=3"
  goto :cleanup
)
"%WORK%\%BASE%\node.exe" "%APP%\install.js" --add-node %*
set "EC=!errorlevel!"
goto :cleanup

:manual
echo.
echo    Install Node.js %NODE_MIN% or newer from https://nodejs.org/
echo    (or: winget install OpenJS.NodeJS.LTS), then run install.bat again.
set "EC=1"

:cleanup
if defined WORK if exist "%WORK%" rmdir /s /q "%WORK%" >nul 2>&1

:end
echo.
if "%EC%"=="0" (
  echo .. Video and Audio Extractor Helper is ready. Restart Firefox.
) else (
  echo .. Installation failed with exit code %EC%.
)
pause
exit /b %EC%
