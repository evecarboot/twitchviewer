@echo off
setlocal EnableExtensions
set "FOUND=0"
set "SHORTCUT1=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Financial News Viewer.lnk"
set "SHORTCUT2=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Global Video Wall.lnk"
if exist "%SHORTCUT1%" (
  del "%SHORTCUT1%"
  echo Removed startup shortcut Financial News Viewer.lnk.
  set "FOUND=1"
)
if exist "%SHORTCUT2%" (
  del "%SHORTCUT2%"
  echo Removed startup shortcut Global Video Wall.lnk.
  set "FOUND=1"
)
if "%FOUND%"=="0" echo No video wall startup shortcut was installed.
pause
