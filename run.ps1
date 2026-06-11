# MAESTRO 개발 모드 실행 스크립트
# 사용: .\run.ps1

$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot

Write-Host ""
Write-Host "=== MAESTRO 시작 ===" -ForegroundColor Cyan

# Claude Code 환경에서 상속된 Electron 관련 변수 제거
Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

# Python 백엔드가 이미 실행 중인지 확인
$backendRunning = $false
try {
  $resp = Invoke-WebRequest -Uri "http://127.0.0.1:8000/api/stats" -TimeoutSec 2 -UseBasicParsing -ErrorAction Stop
  $backendRunning = $true
  Write-Host "[Backend] 이미 실행 중 (http://127.0.0.1:8000)" -ForegroundColor Green
} catch {}

# 백엔드가 없으면 숨김(백그라운드)으로 시작 — 콘솔 창 없음, 로그는 logs\backend.log
if (-not $backendRunning) {
  Write-Host "[Backend] 백그라운드 시작 중... (로그: logs\backend.log)" -ForegroundColor Yellow
  New-Item -ItemType Directory -Force "$Root\logs" | Out-Null
  Start-Process -FilePath "poetry" `
    -ArgumentList "run maestro-web --host 127.0.0.1 --port 8000" `
    -WorkingDirectory $Root `
    -WindowStyle Hidden `
    -RedirectStandardOutput "$Root\logs\backend.log" `
    -RedirectStandardError "$Root\logs\backend.err.log"

  # 최대 15초 대기
  $timeout = 30
  $waited = 0
  while ($waited -lt $timeout) {
    Start-Sleep -Milliseconds 500
    $waited++
    try {
      Invoke-WebRequest -Uri "http://127.0.0.1:8000/api/stats" -TimeoutSec 1 -UseBasicParsing -ErrorAction Stop | Out-Null
      Write-Host "[Backend] 준비됨" -ForegroundColor Green
      break
    } catch {}
  }
  if ($waited -ge $timeout) {
    Write-Host "[Backend] 시작 타임아웃 - 수동으로 확인하세요" -ForegroundColor Red
  }
}

# Electron 실행
$electronExe = "$Root\electron\node_modules\electron\dist\electron.exe"
$appDir = "$Root\electron"

if (-not (Test-Path $electronExe)) {
  Write-Host "[오류] Electron 미설치. 다음 실행: cd electron && npm install" -ForegroundColor Red
  exit 1
}

Write-Host "[Electron] 앱 시작..." -ForegroundColor Yellow
Start-Process -FilePath $electronExe -ArgumentList $appDir
Write-Host "[완료] MAESTRO 창이 열렸습니다." -ForegroundColor Cyan
