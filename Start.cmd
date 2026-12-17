@echo off
setlocal
cd /d "%~dp0" || exit /b 1
node -e "process.exit(Number(process.versions.node.split('.')[0] !== '24'))" 2>nul && where npm.cmd >nul 2>&1 && goto launch
set "name=node-v24.24.0-win-x64"
set "sha=97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc"
if /i "%PROCESSOR_ARCHITECTURE%"=="ARM64" (
  set "name=node-v24.24.0-win-arm64"
  set "sha=e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f"
)
if exist ".local-node\%name%\npm.cmd" goto portable
echo Downloading Node.js 24 into this folder...
if not exist ".local-node" mkdir ".local-node"
curl.exe -fL --retry 3 "https://nodejs.org/dist/v24.24.0/%name%.zip" -o ".local-node\node.zip" || goto error
powershell.exe -NoProfile -Command "if ((Get-FileHash -Algorithm SHA256 '.local-node\node.zip').Hash -ne '%sha%') { throw 'Node checksum failed' }" || goto error
tar.exe -xf ".local-node\node.zip" -C ".local-node" || goto error
del ".local-node\node.zip"
:portable
set "PATH=%CD%\.local-node\%name%;%PATH%"
:launch
node scripts/local.mjs %*
if not errorlevel 1 exit /b 0
:error
echo Setup stopped. Check the message above, then reopen Start.cmd to retry.
if not defined CI pause
exit /b 1
