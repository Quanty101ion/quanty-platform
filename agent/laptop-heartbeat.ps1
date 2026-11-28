<#
.SYNOPSIS
  Quanty laptop heartbeat: once a minute sends CPU/RAM/GPU/disk status to the Quanty platform.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File laptop-heartbeat.ps1 -Url https://<domain> -Key <LAPTOP_KEY>
  # or set env QUANTY_URL / QUANTY_LAPTOP_KEY and run without params
  # -Once : send a single heartbeat and exit (for testing)
#>
param(
  [string]$Url = $env:QUANTY_URL,
  [string]$Key = $env:QUANTY_LAPTOP_KEY,
  [int]$IntervalSec = 60,
  [string[]]$Jobs = @(),
  [switch]$Once
)
$ErrorActionPreference = 'Continue'
if (-not $Url -or -not $Key) { Write-Error 'Укажи -Url и -Key (или переменные QUANTY_URL и QUANTY_LAPTOP_KEY).'; exit 1 }
$endpoint = $Url.TrimEnd('/') + '/api/heartbeat'

function Get-QuantyStatus {
  $os  = Get-CimInstance Win32_OperatingSystem
  $cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
  $load = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average
  $gpus = @()
  $smi = Get-Command nvidia-smi -ErrorAction SilentlyContinue
  if ($smi) {
    & $smi.Source --query-gpu=name,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits 2>$null | ForEach-Object {
      $p = $_ -split ',\s*'
      if ($p.Count -ge 4) { $gpus += @{ name = $p[0]; loadPercent = [int]$p[1]; memUsedMB = [int]$p[2]; memTotalMB = [int]$p[3] } }
    }
  }
  if (-not $gpus) { Get-CimInstance Win32_VideoController | ForEach-Object { $gpus += @{ name = $_.Name } } }
  $disks = Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object {
    @{ name = $_.DeviceID; freeGB = [math]::Round($_.FreeSpace / 1GB, 1); totalGB = [math]::Round($_.Size / 1GB, 1) }
  }
  $totalGB = [math]::Round($os.TotalVisibleMemorySize / 1MB, 1)
  $freeGB  = [math]::Round($os.FreePhysicalMemory / 1MB, 1)
  @{
    hostname    = $env:COMPUTERNAME
    cpu         = @{ name = $cpu.Name.Trim(); loadPercent = [int]$load }
    ram         = @{ totalGB = $totalGB; usedGB = [math]::Round($totalGB - $freeGB, 1) }
    gpu         = @($gpus)
    disks       = @($disks)
    jobs        = @($Jobs)
    uptimeHours = [math]::Round(((Get-Date) - $os.LastBootUpTime).TotalHours, 1)
    sentAt      = (Get-Date).ToUniversalTime().ToString('o')
  }
}

while ($true) {
  try {
    $body = Get-QuantyStatus | ConvertTo-Json -Depth 5 -Compress
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
    Invoke-RestMethod -Uri $endpoint -Method Post -Headers @{ 'X-Laptop-Key' = $Key } -ContentType 'application/json; charset=utf-8' -Body $bytes -TimeoutSec 20 | Out-Null
    Write-Host "$(Get-Date -Format 'HH:mm:ss') heartbeat OK"
  } catch {
    Write-Warning "$(Get-Date -Format 'HH:mm:ss') heartbeat failed: $($_.Exception.Message)"
  }
  if ($Once) { break }
  Start-Sleep -Seconds $IntervalSec
}
