@echo off
setlocal EnableExtensions
cd /d "%~dp0"

rem Optional kiosk mode is enabled by View Global Video Wall Kiosk.bat.
set "WALL_BROWSER="
set "WALL_PROFILE=%LOCALAPPDATA%\GlobalVideoWallBrowser"
if defined WALL_KIOSK (
  if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "WALL_BROWSER=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
  if not defined WALL_BROWSER if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "WALL_BROWSER=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
  if not defined WALL_BROWSER if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" set "WALL_BROWSER=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
  if not defined WALL_BROWSER if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" set "WALL_BROWSER=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
)

rem Reuse an already-running local TwitchViewer/Financial News server.
set "SERVER_UP=0"
set "ACTIVE_SCHEME="
for /l %%I in (1,1,6) do (
  curl.exe -k -s --max-time 2 "https://127.0.0.1:3000/api/status" >nul 2>nul
  if not errorlevel 1 (
    set "SERVER_UP=1"
    set "ACTIVE_SCHEME=https"
    goto ServerReady
  )
  curl.exe -s --max-time 2 "http://127.0.0.1:3000/api/status" >nul 2>nul
  if not errorlevel 1 (
    set "SERVER_UP=1"
    set "ACTIVE_SCHEME=http"
    goto ServerReady
  )
  if %%I LSS 6 ping -n 2 127.0.0.1 >nul
)

:ServerReady
if "%SERVER_UP%"=="1" (
  echo Local server is already running. Opening Global Video Wall...
  set "WALL_URL=%ACTIVE_SCHEME%://127.0.0.1:3000/financial"
  if defined WALL_KIOSK set "WALL_URL=%ACTIVE_SCHEME%://127.0.0.1:3000/financial?kiosk=1"
  if defined WALL_BROWSER (
    start "" "%WALL_BROWSER%" --kiosk "--user-data-dir=%WALL_PROFILE%" "%WALL_URL%"
  ) else (
    start "" "%WALL_URL%"
  )
  exit /b 0
)

call :EnsureNode
if errorlevel 1 exit /b 1

echo.
echo Ensuring npm packages are installed ^(may take a few seconds^)...
call npm install
if errorlevel 1 (
  echo npm install failed. Check the messages above.
  pause
  exit /b 1
)

echo.
echo Starting Global Video Wall...
echo The browser will open automatically in a few seconds.
echo Close this window to stop the server.
set "LAUNCH_SCHEME=https"
if exist ".env" findstr /b /i /c:"USE_HTTP=true" ".env" >nul 2>nul && set "LAUNCH_SCHEME=http"
set "WALL_URL=%LAUNCH_SCHEME%://127.0.0.1:3000/financial"
if defined WALL_KIOSK set "WALL_URL=%LAUNCH_SCHEME%://127.0.0.1:3000/financial?kiosk=1"
start "" /min powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Start-Sleep -Seconds 2; if ($env:WALL_BROWSER) { Start-Process -FilePath $env:WALL_BROWSER -ArgumentList @('--kiosk','--user-data-dir=' + $env:WALL_PROFILE,$env:WALL_URL) } else { Start-Process $env:WALL_URL }"
node server.js
if errorlevel 1 (
  echo.
  echo The viewer stopped unexpectedly. The error above explains why.
  echo If it says the port is already in use, another copy may still be starting.
  pause
)
exit /b 0

:EnsureNode
where node >nul 2>nul
if not errorlevel 1 exit /b 0

echo.
echo Node.js was not found on this PC.
echo This viewer needs Node.js ^(includes npm^) to run on your machine.
where winget >nul 2>nul
if not errorlevel 1 (
  echo Installing Node.js LTS using winget...
  winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
  call :RefreshNodePath
  where node >nul 2>nul
  if not errorlevel 1 exit /b 0
)

echo.
echo Automatic install did not complete. Please install Node.js yourself, then run this file again.
pause
start "" "https://nodejs.org/en/download/"
exit /b 1

:RefreshNodePath
set "PATH=%ProgramFiles%\nodejs;%ProgramFiles(x86)%\nodejs;%LOCALAPPDATA%\Programs\nodejs;%PATH%"
exit /b 0
