<#
.SYNOPSIS
  Quanty laptop heartbeat: sends CPU/RAM/GPU/disk status to the Quanty platform.
.DESCRIPTION
  Ключ читается из DPAPI-файла laptop.key рядом со скриптом (CurrentUser).
  Сохранить ключ:  powershell -ExecutionPolicy Bypass -File .\laptop-heartbeat.ps1 -SaveKey
  Разовая отправка: тот же файл с -Once (так же запускает Планировщик каждую минуту).
.NOTES
  Не передавай ключ в аргументах командной строки и не клади его в переменные среды Планировщика.
#>
param(
  [string]$Url = $(if ($env:QUANTY_URL) { $env:QUANTY_URL } else { 'https://quanty-hub-production.up.railway.app' }),
  [string]$Key = $env:QUANTY_LAPTOP_KEY,
  [string]$KeyPath = '',
  [int]$IntervalSec = 60,
  [string[]]$Jobs = @(),
  [switch]$Once,
  [switch]$SaveKey
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
if (-not $KeyPath) { $KeyPath = Join-Path $PSScriptRoot 'laptop.key' }

function Protect-LaptopKey([string]$Plain, [string]$Path) {
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($Plain)
  $protected = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  $dir = Split-Path -Parent $Path
  if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  [System.IO.File]::WriteAllBytes($Path, $protected)
}

function Unprotect-LaptopKey([string]$Path) {
  if (-not (Test-Path $Path)) { return $null }
  $raw = [System.IO.File]::ReadAllBytes($Path)
  $plain = [System.Security.Cryptography.ProtectedData]::Unprotect($raw, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  return [System.Text.Encoding]::UTF8.GetString($plain)
}

if ($SaveKey) {
  $secure = Read-Host 'Вставь LAPTOP_KEY из Railway (Variables сервиса quanty-hub)' -AsSecureString
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try {
    $plain = [Runtime.InteropServices.Marshal]::PtrToStringUni($ptr)
  } finally {
    if ($ptr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
  }
  if (-not $plain) { Write-Error 'Ключ пустой, ничего не сохранил.'; exit 1 }
  Protect-LaptopKey -Plain $plain -Path $KeyPath
  $Key = $plain
  $plain = $null
  Write-Host "Ключ сохранён (DPAPI CurrentUser): $KeyPath"
  $Once = $true
  $task = Get-ScheduledTask -TaskName 'QuantyHeartbeat' -ErrorAction SilentlyContinue
  if ($task) {
    Enable-ScheduledTask -TaskName 'QuantyHeartbeat' -ErrorAction SilentlyContinue | Out-Null
    Start-ScheduledTask -TaskName 'QuantyHeartbeat' -ErrorAction SilentlyContinue
  }
}

if (-not $Key) { $Key = Unprotect-LaptopKey -Path $KeyPath }
if (-not $Url -or -not $Key) {
  Write-Error 'Нет URL или ключа. Сохрани ключ: powershell -ExecutionPolicy Bypass -File .\laptop-heartbeat.ps1 -SaveKey'
  exit 1
}
$endpoint = $Url.TrimEnd('/') + '/api/heartbeat'

function Get-QuantyStatus {
  $os  = Get-CimInstance Win32_OperatingSystem
  $cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
  $load = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average
  $gpus = @()
  $smi = Get-Command nvidia-smi -ErrorAction SilentlyContinue
  if (-not $smi) {
    $nvidia = @(
      'C:\Windows\System32\nvidia-smi.exe',
      'C:\Program Files\NVIDIA Corporation\NVSMI\nvidia-smi.exe'
    ) | Where-Object { Test-Path $_ } | Select-Object -First 1
    if ($nvidia) { $smi = Get-Command $nvidia }
  }
  if ($smi) {
    & $smi.Source --query-gpu=name,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits 2>$null | ForEach-Object {
      $p = $_ -split ',\s*'
      if ($p.Count -ge 4) { $gpus += @{ name = $p[0].Trim(); loadPercent = [int]$p[1]; memUsedMB = [int]$p[2]; memTotalMB = [int]$p[3] } }
    }
  }
  if (-not $gpus) { Get-CimInstance Win32_VideoController | ForEach-Object { if ($_.Name) { $gpus += @{ name = $_.Name } } } }
  $disks = Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object {
    # Skip small fixed volumes such as the ~1 GB 'Windows RE tools' recovery partition (T:)
    if ($_.Size -and $_.Size -ge 20GB) { @{ name = $_.DeviceID; freeGB = [math]::Round($_.FreeSpace / 1GB, 1); totalGB = [math]::Round($_.Size / 1GB, 1) } }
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

$logDir = Join-Path $PSScriptRoot 'logs'
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
$logFile = Join-Path $logDir 'heartbeat.log'
function Write-HbLog([string]$Message, [string]$Level = 'INFO') {
  $line = '{0} [{1}] {2}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Level, $Message
  Add-Content -Path $logFile -Value $line -Encoding UTF8 -ErrorAction SilentlyContinue
}

while ($true) {
  try {
    $body = Get-QuantyStatus | ConvertTo-Json -Depth 5 -Compress
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
    Invoke-RestMethod -Uri $endpoint -Method Post -Headers @{ 'X-Laptop-Key' = $Key } -ContentType 'application/json; charset=utf-8' -Body $bytes -TimeoutSec 20 | Out-Null
    Write-HbLog 'heartbeat OK'
    if (-not $Once) { Write-Host "$(Get-Date -Format 'HH:mm:ss') heartbeat OK" }
  } catch {
    Write-HbLog $_.Exception.Message 'ERROR'
    if (-not $Once) { Write-Warning "$(Get-Date -Format 'HH:mm:ss') heartbeat failed: $($_.Exception.Message)" }
    if ($Once) { exit 1 }
  }
  if ($Once) { break }
  Start-Sleep -Seconds $IntervalSec
}
