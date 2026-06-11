# MAESTRO backend idempotent launcher (used by the scheduled task).
# - If the backend is already listening on :8000 -> exit silently.
# - Otherwise start maestro-web hidden with logs under logs\.
# ASCII-only on purpose: PS 5.1 misreads BOM-less UTF-8 Korean comments.

$ErrorActionPreference = 'SilentlyContinue'
$Root = Split-Path $PSScriptRoot -Parent

try {
  $resp = Invoke-WebRequest -Uri 'http://127.0.0.1:8000/api/stats' -TimeoutSec 3 -UseBasicParsing -ErrorAction Stop
  if ($resp.StatusCode -lt 500) { exit 0 }  # already running
} catch {}

New-Item -ItemType Directory -Force (Join-Path $Root 'logs') | Out-Null

# poetry may not be on PATH inside a scheduled-task session -> resolve explicitly
$poetry = 'poetry'
$localPoetry = Join-Path $env:USERPROFILE '.local\bin\poetry.exe'
if (-not (Get-Command poetry -ErrorAction SilentlyContinue) -and (Test-Path $localPoetry)) {
  $poetry = $localPoetry
}

Start-Process -FilePath $poetry `
  -ArgumentList 'run maestro-web --host 127.0.0.1 --port 8000' `
  -WorkingDirectory $Root `
  -WindowStyle Hidden `
  -RedirectStandardOutput (Join-Path $Root 'logs\backend.log') `
  -RedirectStandardError  (Join-Path $Root 'logs\backend.err.log')
