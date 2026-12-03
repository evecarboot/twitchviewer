@echo off
setlocal EnableExtensions
cd /d "%~dp0"
echo This will explicitly add Global Video Wall to Windows sign-in startup for this user.
set /p CONFIRM=Continue? [Y/N] 
if /i not "%CONFIRM%"=="Y" exit /b 0
set "TARGET=%~dp0View Global Video Wall Kiosk.bat"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ws=New-Object -ComObject WScript.Shell; $s=$ws.CreateShortcut(\"$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\Global Video Wall.lnk\"); $s.TargetPath='%TARGET%'; $s.WorkingDirectory='%~dp0'; $s.Save()"
if errorlevel 1 (
  echo Could not create the startup shortcut.
  pause
  exit /b 1
)
echo Startup shortcut created. It will run in kiosk fullscreen after you sign in to Windows.
pause
