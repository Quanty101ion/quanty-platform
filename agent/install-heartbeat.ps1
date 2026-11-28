<#
.SYNOPSIS
  Ставит Quanty heartbeat: папка, скрипт уже должен лежать рядом, задача Планировщика.
  Ключ этим скриптом не принимается и не пишется в задачу.
#>
param(
  [string]$InstallDir = '',
  [string]$Url = 'https://quanty-hub-production.up.railway.app',
  [string]$TaskName = 'QuantyHeartbeat'
)
$ErrorActionPreference = 'Stop'
if (-not $InstallDir) { $InstallDir = Join-Path $env:USERPROFILE 'QuantyHub' }
New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
$here = $PSScriptRoot
$src = Join-Path $here 'laptop-heartbeat.ps1'
$dst = Join-Path $InstallDir 'laptop-heartbeat.ps1'
if (-not (Test-Path $src)) { throw "Не найден $src" }
$srcFull = (Resolve-Path $src).Path
$dstFull = [System.IO.Path]::GetFullPath($dst)
if ($srcFull -ne $dstFull) { Copy-Item -LiteralPath $src -Destination $dst -Force }
$logs = Join-Path $InstallDir 'logs'
New-Item -ItemType Directory -Path $logs -Force | Out-Null

# Fully hidden launch: wscript (no console) -> run-hidden.vbs -> powershell with window style 0
$vbsSrc = Join-Path $here 'run-hidden.vbs'
$vbsDst = Join-Path $InstallDir 'run-hidden.vbs'
if (-not (Test-Path $vbsSrc)) { throw "Не найден $vbsSrc" }
if ((Resolve-Path $vbsSrc).Path -ne [System.IO.Path]::GetFullPath($vbsDst)) { Copy-Item -LiteralPath $vbsSrc -Destination $vbsDst -Force }
$arg = "//B //NoLogo `"$vbsDst`""
$action = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\wscript.exe') -Argument $arg -WorkingDirectory $InstallDir
$triggerLogon = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$triggerRepeat = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(1)) -RepetitionInterval (New-TimeSpan -Minutes 1) -RepetitionDuration (New-TimeSpan -Days 3650)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 4) -Hidden
try { $settings.Hidden = $true } catch {}
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($triggerLogon, $triggerRepeat) -Settings $settings -Principal $principal -Description 'Quanty Hub laptop heartbeat every minute' -Force | Out-Null

# Enable and start right away only when the DPAPI key already exists
$keyPath = Join-Path $InstallDir 'laptop.key'
$result = [ordered]@{
  installDir = $InstallDir
  script     = $dst
  task       = $TaskName
  keyPresent = [bool](Test-Path $keyPath)
}
if (Test-Path $keyPath) {
  Enable-ScheduledTask -TaskName $TaskName | Out-Null
  Start-ScheduledTask -TaskName $TaskName
} else {
  Disable-ScheduledTask -TaskName $TaskName | Out-Null
}
$result | ConvertTo-Json -Compress
