$s = (Get-Counter '\GPU Engine(*)\Utilization Percentage' -ErrorAction SilentlyContinue).CounterSamples
Write-Output ("total samples: " + @($s).Count)
$s | Select-Object -First 6 InstanceName | Format-Table | Out-String | Write-Output
$dec = $s | Where-Object { $_.InstanceName -like '*engtype_VideoDecode*' }
Write-Output ("decode instances: " + @($dec).Count)
$dec | Select-Object -First 4 InstanceName, CookedValue | Format-Table | Out-String | Write-Output
