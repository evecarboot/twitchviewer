# Installs the TwitchViewer Intelligence sidecar as a limited interactive-user
# scheduled task in OBSERVATION-ONLY mode. No elevation required or used:
# the task runs as the current user, only when that user is logged on.
#
# Safety properties:
#  - observation-only: delivery stays whatever config says (dry-run default)
#  - no duplicate processes: the service singleton lock refuses second instances
#  - fail closed when the wall/session is unavailable (capture layer)
#  - bounded restart: 3 rapid retries, then stops until next logon
#  - below-normal priority so the wall/decode always wins contention
#
# usage: powershell -NoProfile -ExecutionPolicy Bypass -File install-task.ps1 [-Uninstall]
param([switch]$Uninstall)

$TaskName = 'TwitchViewerIntelligence'
$RepoDir = 'C:\TwitchViewerDev\twitchviewer\intelligence'
$NodeExe = (Get-Command node.exe).Source

if ($Uninstall) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Output "task $TaskName removed (if it existed)"
  exit 0
}

if (-not $NodeExe) { Write-Error 'node.exe not found on PATH'; exit 1 }
if (-not (Test-Path "$RepoDir\src\service.mjs")) { Write-Error "service.mjs not found in $RepoDir"; exit 1 }

# NOTE: this points at the DEV checkout. The service is self-contained within
# intelligence/ and stores all state on D:, so checkout updates do not affect
# a running instance until restart.
$action = New-ScheduledTaskAction -Execute $NodeExe -Argument '--no-warnings src/service.mjs' -WorkingDirectory $RepoDir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet `
  -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 2) `
  -ExecutionTimeLimit (New-TimeSpan -Hours 0) `
  -Priority 7 `
  -MultipleInstances IgnoreNew `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Write-Output "installed task '$TaskName' (interactive user $env:USERNAME, limited, at-logon, below-normal priority)"
Write-Output 'start now with:  Start-ScheduledTask -TaskName TwitchViewerIntelligence'
Write-Output 'observe with:    node src/cli.mjs status   (in the intelligence dir)'
Write-Output 'uninstall with:  powershell -File install-task.ps1 -Uninstall'
