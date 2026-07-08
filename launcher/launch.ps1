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

# Note: the already-running check + profile dir are brand-specific, so they live
# in the launch block below (after the browser brand is resolved).

# -- 1. backend: start (or self-heal) hidden if not healthy.
#    Probe /api/stats/health (DB-free, fast) - same criterion as the watchdog, so a
#    hung/broken-but-listening instance is also detected and replaced, not reused.
$alive = $false
try {
  $r = Invoke-WebRequest -Uri "$Url/api/stats/health" -TimeoutSec 3 -UseBasicParsing -ErrorAction Stop
  if ($r.StatusCode -lt 500) { $alive = $true }
} catch {}
if (-not $alive) {
  # start_backend_service.ps1 already waits for health itself; this loop only
  # covers the case where that wait timed out but the backend comes up late.
  & (Join-Path $MaestroRoot 'build\start_backend_service.ps1')
  foreach ($i in 1..30) {
    Start-Sleep -Seconds 1
    try {
      $r = Invoke-WebRequest -Uri "$Url/api/stats/health" -TimeoutSec 2 -UseBasicParsing -ErrorAction Stop
      if ($r.StatusCode -lt 500) { $alive = $true; break }
    } catch {}
  }
}

# -- 2. pick a HEALTHY Chromium browser (Edge preferred, Chrome fallback).
#    Edge auto-updates can momentarily leave the active version folder without
#    msedge_elf.dll (mid-update), which crashes app-mode launch with a Windows
#    system-error dialog ("msedge_elf.dll is missing"). Detect that at the file
#    level and fall back to Chrome so the MAESTRO window still opens.
function Resolve-Browser($appPathKey, $candidates) {
  $exe = $null
  try { $exe = (Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\$appPathKey" -ErrorAction Stop).'(default)' } catch {}
  if (-not $exe -or -not (Test-Path $exe)) {
    foreach ($c in $candidates) { if ($c -and (Test-Path $c)) { $exe = $c; break } }
  }
  if ($exe -and (Test-Path $exe)) { return $exe } else { return $null }
}

# Healthy if the *_elf.dll loader exists next to the exe (Chrome layout) or in
# the version folder matching the exe (Edge layout). Missing => broken install.
function Test-ChromiumHealthy($exe) {
  if (-not $exe -or -not (Test-Path $exe)) { return $false }
  try {
    $base = Split-Path $exe
    $elf = (Split-Path $exe -Leaf) -replace '\.exe$', '_elf.dll'
    if (Test-Path (Join-Path $base $elf)) { return $true }
    $ver = (Get-Item $exe).VersionInfo.ProductVersion
    if ($ver -and (Test-Path (Join-Path $base (Join-Path $ver $elf)))) { return $true }
    return $false
  } catch { return $false }
}

$edge = Resolve-Browser 'msedge.exe' @(
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
)
$chrome = Resolve-Browser 'chrome.exe' @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe"
)

# healthy Edge -> healthy Chrome -> any Chrome (beats a broken Edge) -> Edge.
$browser = $null
if (Test-ChromiumHealthy $edge) { $browser = $edge }
elseif (Test-ChromiumHealthy $chrome) { $browser = $chrome }
elseif ($chrome) { $browser = $chrome }
elseif ($edge) { $browser = $edge }

if ($browser) {
  # Per-brand profile dir: Edge keeps the existing 'profile'; Chrome gets its own
  # so a brand switch never fights over Local State / SingletonLock / extensions.
  $procName = Split-Path $browser -Leaf                      # msedge.exe | chrome.exe
  $brand = $procName -replace '\.exe$', ''                   # msedge | chrome
  $Profile = if ($brand -eq 'msedge') { Join-Path $PSScriptRoot 'profile' }
             else { Join-Path $PSScriptRoot ("profile-" + $brand) }

  # Already running? Match THIS brand's real app window (--app=, not a --type= helper)
  # so the Chrome fallback path is also dedup-protected, not just Edge.
  $existing = Get-CimInstance Win32_Process -Filter "Name='$procName'" |
    Where-Object {
      $_.CommandLine -match [regex]::Escape($Profile) -and
      $_.CommandLine -match '--app=' -and
      $_.CommandLine -notmatch '--type='
    }
  if ($existing) { exit 0 }  # app window already open - do not spawn a duplicate

  # Open at 90% of the primary monitor working area, centered.
  $winW = 1440; $winH = 900; $posX = 80; $posY = 60
  try {
    Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
    $area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $winW = [int]($area.Width * 0.9)
    $winH = [int]($area.Height * 0.9)
    $posX = [int]($area.X + ($area.Width - $winW) / 2)
    $posY = [int]($area.Y + ($area.Height - $winH) / 2)
  } catch {}  # fall back to fixed size if screen metrics unavailable
  Start-Process -FilePath $browser -ArgumentList @(
    "--user-data-dir=$Profile",       # isolated lifetime + own window-size memory
    "--app=$Url",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-mode",
    "--window-size=$winW,$winH",
    "--window-position=$posX,$posY"
  )
} else {
  Start-Process $Url
}
