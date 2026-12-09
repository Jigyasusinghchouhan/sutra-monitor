<#
.SYNOPSIS
  Installs (or removes) the monitoring agent on Windows as a Scheduled Task running as SYSTEM.
.DESCRIPTION
  Run from the repo root in an ELEVATED PowerShell after `npm ci; npm run agent:build`:
    .\scripts\install-agent.ps1 -MonitorUrl https://sutra.breezestay.in -EnrollmentToken <token>
    .\scripts\install-agent.ps1 -Uninstall
  Layout:
    C:\Program Files\MonitorAgent\bin\node.exe, dist\*.js, start-agent.ps1   (admin-writable only)
    C:\ProgramData\monitor-agent\agent.env, credential                        (SYSTEM + Administrators only)
  The enrollment token is single-use; it is removed from agent.env only after the credential file exists,
  so a failed first start can simply be retried.
#>
[CmdletBinding()]
param(
  [string]$MonitorUrl = $env:MONITOR_URL,
  [string]$EnrollmentToken = $env:MONITOR_ENROLLMENT_TOKEN,
  [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'

$TaskName   = 'MonitorAgent'
$InstallDir = Join-Path $env:ProgramFiles 'MonitorAgent'
$DataDir    = Join-Path $env:ProgramData 'monitor-agent'
$EnvFile    = Join-Path $DataDir 'agent.env'
$Credential = Join-Path $DataDir 'credential'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Run this script from an elevated (Administrator) PowerShell.'
}

function Restrict-Acl([string]$Path) {
  # SYSTEM (S-1-5-18) and Administrators (S-1-5-32-544) only; SIDs so it works on any Windows language.
  & icacls.exe $Path /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "icacls failed for $Path" }
}

function Stop-Agent {
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  }
  # The wrapper's node child may outlive the task stop: end only processes running OUR node.exe.
  $ourNode = (Join-Path $InstallDir 'bin\node.exe')
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -eq $ourNode } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 1
}

if ($Uninstall) {
  Stop-Agent
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  }
  if (Test-Path $InstallDir) { Remove-Item -Recurse -Force $InstallDir }
  if (Test-Path $DataDir)    { Remove-Item -Recurse -Force $DataDir }
  Write-Host 'Monitor agent uninstalled.'
  return
}

if (-not $MonitorUrl)      { throw 'Pass -MonitorUrl https://... (or set MONITOR_URL).' }
if (-not $EnrollmentToken) { throw 'Pass -EnrollmentToken <token> from the dashboard (or set MONITOR_ENROLLMENT_TOKEN).' }
if ($MonitorUrl -notmatch '^https://') { throw 'MonitorUrl must be https://' }
if ($MonitorUrl -match '[\r\n]' -or $EnrollmentToken -match '[\r\n]') { throw 'Invalid characters in MonitorUrl/EnrollmentToken.' }

$nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCmd) { throw 'Node.js 20+ is required (node.exe not found on PATH).' }
$nodeSrc = $nodeCmd.Source
& $nodeSrc -e "if (Number(process.versions.node.split('.')[0]) < 20) process.exit(1)"
if ($LASTEXITCODE -ne 0) { throw 'Node.js 20+ is required.' }

$distSrc = Join-Path (Get-Location) 'apps\agent\dist'
if (-not (Test-Path (Join-Path $distSrc 'index.js'))) { throw "Agent not built: $distSrc\index.js missing. Run 'npm run agent:build' from the repo root." }

# Re-install: stop the running instance first; a new token means a new server record, so start from a clean credential.
Stop-Agent
New-Item -ItemType Directory -Force -Path (Join-Path $InstallDir 'bin'), (Join-Path $InstallDir 'dist'), $DataDir | Out-Null
# Admin-only runtime: SYSTEM must never execute code from a user-writable path.
Restrict-Acl $DataDir
Copy-Item -Force $nodeSrc (Join-Path $InstallDir 'bin\node.exe')
Get-ChildItem (Join-Path $InstallDir 'dist') -Filter *.js | Remove-Item -Force
Copy-Item -Force (Join-Path $distSrc '*.js') (Join-Path $InstallDir 'dist')
Remove-Item -Force $Credential -ErrorAction SilentlyContinue

$interval = if ($env:MONITOR_HEARTBEAT_INTERVAL_MS) { $env:MONITOR_HEARTBEAT_INTERVAL_MS } else { '10000' }
$envLines = @(
  "MONITOR_URL=$MonitorUrl",
  "MONITOR_ENROLLMENT_TOKEN=$EnrollmentToken",
  "MONITOR_CREDENTIAL_PATH=$Credential",
  "MONITOR_HEARTBEAT_INTERVAL_MS=$interval"
)
[System.IO.File]::WriteAllLines($EnvFile, $envLines, (New-Object System.Text.UTF8Encoding($false)))

# Wrapper: loads agent.env (re-read on every start, so token removal / edits apply) and restarts node if it exits.
$wrapper = @'
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$envFile = Join-Path $env:ProgramData 'monitor-agent\agent.env'
while ($true) {
  if (Test-Path $envFile) {
    foreach ($line in Get-Content $envFile) {
      if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') { [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process') }
    }
  }
  & (Join-Path $root 'bin\node.exe') (Join-Path $root 'dist\index.js')
  Start-Sleep -Seconds 5
}
'@
Set-Content -Path (Join-Path $InstallDir 'start-agent.ps1') -Value $wrapper -Encoding UTF8

$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}"' -f (Join-Path $InstallDir 'start-agent.ps1'))
$trigger = New-ScheduledTaskTrigger -AtStartup
$taskPrincipal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -Hidden -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $taskPrincipal -Settings $settings `
  -Description 'Sutra monitoring agent' -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

$enrolled = $false
for ($i = 0; $i -lt 30; $i++) {
  if ((Test-Path $Credential) -and ((Get-Item $Credential).Length -gt 0)) { $enrolled = $true; break }
  Start-Sleep -Seconds 1
}
if ($enrolled) {
  # Only after enrollment succeeded: drop the single-use token from disk.
  $kept = Get-Content $EnvFile | Where-Object { $_ -notmatch '^MONITOR_ENROLLMENT_TOKEN=' }
  [System.IO.File]::WriteAllLines($EnvFile, [string[]]$kept, (New-Object System.Text.UTF8Encoding($false)))
  Write-Host "Agent enrolled and running. Check: Get-ScheduledTask -TaskName $TaskName"
} else {
  Write-Warning "Agent started but has not enrolled yet. Token kept in $EnvFile for retry (re-run this script after fixing the cause; check the URL/token and that the host can reach $MonitorUrl)."
  exit 1
}
