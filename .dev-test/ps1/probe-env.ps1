Add-Type -AssemblyName System.Windows.Forms
Write-Output ("primary-monitor-px: " + [System.Windows.Forms.SystemInformation]::PrimaryMonitorSize.Width + "x" + [System.Windows.Forms.SystemInformation]::PrimaryMonitorSize.Height)
$lp = (Get-ItemProperty 'HKCU:\Control Panel\Desktop' -Name LogPixels -ErrorAction SilentlyContinue).LogPixels
Write-Output ("logpixels: " + $lp)
Write-Output '--- gpu process memory counter probe ---'
try {
  $c = (Get-Counter '\GPU Process Memory(*)\Dedicated Usage' -ErrorAction Stop).CounterSamples
  Write-Output ("samples: " + @($c).Count)
  $c | Where-Object { $_.CookedValue -gt 100MB } | Select-Object -First 5 InstanceName, CookedValue | Format-Table | Out-String | Write-Output
} catch {
  Write-Output ("err: " + $_.Exception.Message)
}
Write-Output '--- gpu adapter memory ---'
try {
  $a = (Get-Counter '\GPU Adapter Memory(*)\Dedicated Usage' -ErrorAction Stop).CounterSamples
  $a | Select-Object -First 4 InstanceName, CookedValue | Format-Table | Out-String | Write-Output
} catch {
  Write-Output ("err: " + $_.Exception.Message)
}
Write-Output '--- vram total ---'
Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM | Format-Table | Out-String | Write-Output
