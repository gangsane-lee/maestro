# Register / remove the "MAESTRO Background Service" scheduled task.
#   .\install_service.ps1            -> install (logon trigger + 5-min watchdog)
#   .\install_service.ps1 -Uninstall -> remove
# Runs as the current user, no admin required.
# ASCII-only on purpose: PS 5.1 misreads BOM-less UTF-8 Korean comments.

param([switch]$Uninstall)

$ErrorActionPreference = 'Stop'
$TaskName = 'MAESTRO Background Service'
$Root = Split-Path $PSScriptRoot -Parent
$Vbs = Join-Path $Root 'build\run_hidden.vbs'

if ($Uninstall) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host "[OK] removed scheduled task: $TaskName"
  exit 0
}

if (-not (Test-Path $Vbs)) { throw "launcher not found: $Vbs" }

$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ('"{0}"' -f $Vbs)

# Trigger 1: at user logon. Trigger 2: watchdog every 5 minutes (idempotent
# launcher exits instantly when the backend is alive, restarts it when dead).
$tLogon = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$tWatch = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) `
  -RepetitionInterval (New-TimeSpan -Minutes 5) `
  -RepetitionDuration (New-TimeSpan -Days 3650)

# ExecutionTimeLimit must be 0 (disabled): Task Scheduler tracks spawned
# children in the task's job object, so a time limit would kill the backend.
$settings = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Seconds 0)

Register-ScheduledTask -TaskName $TaskName `
  -Action $action -Trigger $tLogon, $tWatch -Settings $settings -Force | Out-Null

Write-Host "[OK] registered scheduled task: $TaskName"
Write-Host "     - starts MAESTRO backend at logon (hidden)"
Write-Host "     - watchdog every 5 min (restart if dead)"
