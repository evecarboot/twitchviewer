# Rebuild capture.exe from source with the in-box .NET Framework 4.x compiler.
# No SDK required. Output deploys to D:\TwitchViewerIntelligence\bin\capture.exe
$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$src = Join-Path $PSScriptRoot 'capture.cs'
$tmp = Join-Path $env:TEMP 'capture-build.exe'
& $csc -nologo -target:exe -platform:x64 -optimize+ "-out:$tmp" $src -reference:System.Drawing.dll
if ($LASTEXITCODE -ne 0) { Write-Error "compile failed"; exit 1 }
$dest = 'D:\TwitchViewerIntelligence\bin'
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item $tmp (Join-Path $dest 'capture.exe') -Force
Write-Output "built and deployed to $dest\capture.exe"

# wall-guard.exe: UIA layout verifier, resolved in-tree by src/capture.mjs.
$gsrc = Join-Path $PSScriptRoot 'wall-guard.cs'
if (Test-Path $gsrc) {
  $gtmp = Join-Path $env:TEMP 'wall-guard-build.exe'
  $wpf = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\WPF"
  & $csc -nologo -target:exe -platform:x64 -optimize+ "-out:$gtmp" $gsrc "-reference:$wpf\UIAutomationClient.dll" "-reference:$wpf\UIAutomationTypes.dll" "-reference:$wpf\WindowsBase.dll"
  if ($LASTEXITCODE -ne 0) { Write-Error "guard compile failed"; exit 1 }
  Copy-Item $gtmp (Join-Path $PSScriptRoot 'wall-guard.exe') -Force
  Write-Output "wall-guard.exe built in-tree"
}
