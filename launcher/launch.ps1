# MAESTRO Web launcher (Edge app mode, dedicated profile).
# 1) Ensure backend on :8000 (idempotent - reuses maestro's service launcher).
# 2) Open MAESTRO UI as a standalone Edge app window.
#    Dedicated --user-data-dir so the app window's lifetime is fully isolated
#    from the user's normal Edge browsing (closing normal Edge windows or an
#    Edge update/restart can otherwise take the app window down with it).
# ASCII-only comments on purpose: PS 5.1 misreads BOM-less UTF-8 Korean.
#
# This launcher lives in <repo>\launcher; the repo root is its parent.

$ErrorActionPreference = 'SilentlyContinue'
$MaestroRoot = Split-Path -Parent $PSScriptRoot
$Url = 'http://127.0.0.1:8000'
$Profile = Join-Path $PSScriptRoot 'profile'

# -- 0. already running? (dedicated profile makes this easy to detect)
$existing = Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" |
  Where-Object { $_.CommandLine -match [regex]::Escape($Profile) }
if ($existing) { exit 0 }  # window already open - do not spawn a duplicate

# -- 1. backend: start hidden if not alive
$alive = $false
try {
  $r = Invoke-WebRequest -Uri "$Url/api/stats" -TimeoutSec 2 -UseBasicParsing -ErrorAction Stop
  if ($r.StatusCode -lt 500) { $alive = $true }
} catch {}
if (-not $alive) {
  & (Join-Path $MaestroRoot 'build\start_backend_service.ps1')
  foreach ($i in 1..40) {
    Start-Sleep -Milliseconds 700
    try {
      $r = Invoke-WebRequest -Uri "$Url/api/stats" -TimeoutSec 2 -UseBasicParsing -ErrorAction Stop
      if ($r.StatusCode -lt 500) { $alive = $true; break }
    } catch {}
  }
}

# -- 2. find Edge
$edge = $null
try {
  $edge = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe' -ErrorAction Stop).'(default)'
} catch {}
if (-not $edge -or -not (Test-Path $edge)) {
  foreach ($c in @(
    "$env:ProgramFiles(x86)\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
  )) { if (Test-Path $c) { $edge = $c; break } }
}

if ($edge) {
  Start-Process -FilePath $edge -ArgumentList @(
    "--user-data-dir=$Profile",       # isolated lifetime + own window-size memory
    "--app=$Url",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-mode",
    "--window-size=1440,900"
  )
} else {
  Start-Process $Url
}
