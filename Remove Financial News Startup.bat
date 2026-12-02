@echo off
setlocal EnableExtensions
set "SHORTCUT=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Financial News Viewer.lnk"
if exist "%SHORTCUT%" (
  del "%SHORTCUT%"
  echo Financial News Viewer startup shortcut removed.
) else (
  echo No Financial News Viewer startup shortcut was installed.
)
pause
