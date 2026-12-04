# Usage: gpu-process-metrics.ps1 -pids "123,456"
# Emits one JSON line: videoDecode/3D/VRAM isolated to the given PIDs plus
# system-wide adapter dedicated-memory usage for context.
param([string]$pids = "")
$set = @{}
foreach ($p in ($pids -split ',')) {
  if ($p -match '^\d+$') { $set[$p] = $true }
}
$out = [pscustomobject]@{
  videoDecodePercent = 0.0
  gpu3dPercent = 0.0
  vramMB = 0.0
  adapterVramMBMax = 0.0
  matchedProcesses = 0
}
try {
  $eng = (Get-Counter '\GPU Engine(*)\Utilization Percentage' -ErrorAction SilentlyContinue).CounterSamples
  $dec = 0.0; $d3 = 0.0; $matched = @{}
  foreach ($s in $eng) {
    if ($s.Status -ne 0) { continue }
    if ($s.InstanceName -match '^pid_(\d+)_') {
      $procId = $Matches[1]
      if ($set.ContainsKey($procId)) {
        $matched[$procId] = $true
        if ($s.InstanceName -like '*engtype_videodecode*') { $dec += [double]$s.CookedValue }
        elseif ($s.InstanceName -like '*engtype_3d*') { $d3 += [double]$s.CookedValue }
      }
    }
  }
  $out.videoDecodePercent = [math]::Round($dec, 1)
  $out.gpu3dPercent = [math]::Round($d3, 1)
  $out.matchedProcesses = $matched.Count
} catch {}
try {
  $mem = (Get-Counter '\GPU Process Memory(*)\Dedicated Usage' -ErrorAction SilentlyContinue).CounterSamples
  $sum = 0.0
  foreach ($s in $mem) {
    if ($s.Status -ne 0) { continue }
    if ($s.InstanceName -match '^pid_(\d+)_') {
      if ($set.ContainsKey($Matches[1])) { $sum += [double]$s.CookedValue }
    }
  }
  $out.vramMB = [math]::Round($sum / 1MB, 1)
} catch {}
try {
  $ad = (Get-Counter '\GPU Adapter Memory(*)\Dedicated Usage' -ErrorAction SilentlyContinue).CounterSamples
  $max = 0.0
  foreach ($s in $ad) {
    if ($s.Status -ne 0) { continue }
    if ([double]$s.CookedValue -gt $max) { $max = [double]$s.CookedValue }
  }
  $out.adapterVramMBMax = [math]::Round($max / 1MB, 1)
} catch {}
$out | ConvertTo-Json -Compress
