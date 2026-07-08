# MAESTRO backend idempotent launcher + self-healing watchdog.
# Called by the scheduled task "MAESTRO Background Service" (at logon + every 5 min)
# and by launcher\launch.ps1.
#
# Behavior:
#   1. /api/stats/health responds < 500  -> healthy, exit silently.
#   2. Otherwise the backend is down OR alive-but-broken (hung request loop,
#      500-ing process, half-dead after sleep/resume). A listener that never
#      gets killed would block the port forever and every fresh start would
#      die on bind - so kill whatever LISTENS on :8000 first, wait for the
#      port to free, then start a fresh instance.
#   3. Wait until the fresh instance reports healthy (migrations/bots need
#      time) and record the outcome in logs\watchdog.log.
#
# Logs: per-start logs\backend_YYYYMMDD_HHmmss.(log|err.log) so a crash trace
# is never overwritten by the next watchdog tick; files older than 14 days are
# pruned. ASCII-only on purpose: PS 5.1 misreads BOM-less UTF-8 Korean.

$ErrorActionPreference = 'SilentlyContinue'
$Root = Split-Path $PSScriptRoot -Parent
$LogDir = Join-Path $Root 'logs'
New-Item -ItemType Directory -Force $LogDir | Out-Null
$WatchLog = Join-Path $LogDir 'watchdog.log'

function Write-WatchLog($msg) {
  $line = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  Add-Content -Path $WatchLog -Value $line -Encoding UTF8
  $f = Get-Item $WatchLog -ErrorAction SilentlyContinue
  if ($f -and $f.Length -gt 500KB) {   # cap the watchdog log (~last 2000 lines)
    $tail = Get-Content $WatchLog -Tail 2000
    Set-Content -Path $WatchLog -Value $tail -Encoding UTF8
  }
}

# /health is DB-free and cheap - it detects both "process gone" and
# "process alive but broken" (today's failure mode: 500 NameError / hung /api/stats).
function Test-BackendHealthy($timeoutSec) {
  try {
    $resp = Invoke-WebRequest -Uri 'http://127.0.0.1:8000/api/stats/health' `
      -TimeoutSec $timeoutSec -UseBasicParsing -ErrorAction Stop
    return ($resp.StatusCode -lt 500)
  } catch { return $false }
}

# -- 1. healthy -> nothing to do -------------------------------------------------
if (Test-BackendHealthy 5) { exit 0 }

# -- 2. kill whatever holds :8000 (hung / broken instance) -----------------------
$portPids = @()
try {
  $portPids = @((Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction Stop).OwningProcess) |
    Sort-Object -Unique
} catch {
  # fallback for systems without Get-NetTCPConnection: parse netstat
  $portPids = @(netstat -ano | Select-String 'LISTENING' | Select-String ':8000\s' |
    ForEach-Object { ($_ -split '\s+')[-1] }) | Sort-Object -Unique
}
$killed = @()
foreach ($procId in $portPids) {
  $procId = [int]$procId
  if ($procId -le 0 -or $procId -eq $PID) { continue }
  $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
  if ($p) {
    $killed += ('{0}(pid {1})' -f $p.ProcessName, $procId)
    Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
  }
}
if ($killed.Count -gt 0) {
  Write-WatchLog ('backend unhealthy - killed :8000 listener: ' + ($killed -join ', '))
} else {
  Write-WatchLog 'backend not responding (no :8000 listener) - starting fresh'
}

# wait for the port to actually free up (max ~10 s)
foreach ($i in 1..20) {
  $busy = $false
  try { $busy = [bool](Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction Stop) } catch {}
  if (-not $busy) { break }
  Start-Sleep -Milliseconds 500
}

# -- 3. start a fresh instance ----------------------------------------------------
# poetry may not be on PATH inside a scheduled-task session -> resolve explicitly
$poetry = 'poetry'
$localPoetry = Join-Path $env:USERPROFILE '.local\bin\poetry.exe'
if (-not (Get-Command poetry -ErrorAction SilentlyContinue) -and (Test-Path $localPoetry)) {
  $poetry = $localPoetry
}
$stamp = Get-Date -Format 'yyyyMMdd_HHmmss'
Start-Process -FilePath $poetry `
  -ArgumentList 'run maestro-web --host 127.0.0.1 --port 8000' `
  -WorkingDirectory $Root `
  -WindowStyle Hidden `
  -RedirectStandardOutput (Join-Path $LogDir ('backend_{0}.log' -f $stamp)) `
  -RedirectStandardError  (Join-Path $LogDir ('backend_{0}.err.log' -f $stamp))

# prune per-start logs older than 14 days
Get-ChildItem $LogDir -Filter 'backend_*' -ErrorAction SilentlyContinue |
  Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-14) } |
  Remove-Item -Force -ErrorAction SilentlyContinue

# -- 4. verify the fresh instance becomes healthy (cold start: venv + migrations) --
$ok = $false
$waited = 0
foreach ($i in 1..45) {
  Start-Sleep -Seconds 2
  $waited = $i * 2
  if (Test-BackendHealthy 3) { $ok = $true; break }
}
if ($ok) {
  Write-WatchLog ('restart OK - healthy after {0}s (log: backend_{1}.log)' -f $waited, $stamp)
} else {
  Write-WatchLog ('restart attempted but still unhealthy after {0}s - see backend_{1}.err.log; next tick retries' -f $waited, $stamp)
}
