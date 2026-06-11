# MAESTRO 전체 빌드 파이프라인
# 사용법: .\build\build.ps1 [-SkipPython] [-SkipFrontend] [-DevOnly]

param(
  [switch]$SkipPython,
  [switch]$SkipFrontend,
  [switch]$DevOnly  # Electron dev 모드만 실행 (빌드 없이)
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path $PSScriptRoot -Parent

Write-Host ""
Write-Host "=== MAESTRO Desktop Build ===" -ForegroundColor Cyan
Write-Host "Root: $Root" -ForegroundColor DarkGray

# ── Dev 모드 (개발 시 빠른 실행) ──────────────────────────────────────────────
if ($DevOnly) {
  Write-Host ""
  Write-Host "[Dev] Python 백엔드 + Electron 실행..." -ForegroundColor Yellow
  Write-Host "  1. poetry run maestro-web 를 별도 터미널에서 실행하세요." -ForegroundColor DarkGray
  Write-Host "  2. 아래 명령으로 Electron 시작:" -ForegroundColor DarkGray
  Write-Host "     cd $Root\electron && npx electron ." -ForegroundColor White
  exit 0
}

# ── Step 1: React 빌드 ──────────────────────────────────────────────────────
if (-not $SkipFrontend) {
  Write-Host ""
  Write-Host "[1/3] Frontend Build (Vite)..." -ForegroundColor Yellow
  Set-Location "$Root\frontend"
  npm run build
  if ($LASTEXITCODE -ne 0) { throw "Vite build 실패 (exit code $LASTEXITCODE)" }
  Write-Host "[1/3] Frontend OK -> frontend/dist/" -ForegroundColor Green
} else {
  Write-Host "[1/3] Frontend 건너뜀" -ForegroundColor DarkGray
}

# ── Step 2: Python PyInstaller 번들 ────────────────────────────────────────
if (-not $SkipPython) {
  Write-Host ""
  Write-Host "[2/3] Python Bundle (PyInstaller)..." -ForegroundColor Yellow
  Set-Location $Root

  # PyInstaller 설치 확인
  $piCheck = poetry run python -c "import PyInstaller" 2>&1
  if ($LASTEXITCODE -ne 0) {
    Write-Host "  PyInstaller 설치 중..." -ForegroundColor DarkGray
    poetry run pip install pyinstaller --quiet
  }

  poetry run pyinstaller build\maestro.spec --noconfirm --clean
  if ($LASTEXITCODE -ne 0) { throw "PyInstaller 실패 (exit code $LASTEXITCODE)" }

  # 빌드 결과를 backend-dist/로 이동
  $backendDist = "$Root\backend-dist"
  if (Test-Path $backendDist) { Remove-Item $backendDist -Recurse -Force }
  Move-Item "$Root\dist\maestro-web" $backendDist
  Write-Host "[2/3] Python OK -> backend-dist/" -ForegroundColor Green
} else {
  Write-Host "[2/3] Python 건너뜀" -ForegroundColor DarkGray
}

# ── Step 3: Electron 패키징 ─────────────────────────────────────────────────
Write-Host ""
Write-Host "[3/3] Electron Packaging (electron-builder)..." -ForegroundColor Yellow
Set-Location "$Root\electron"

if (-not (Test-Path "node_modules")) {
  Write-Host "  npm 의존성 설치 중..." -ForegroundColor DarkGray
  npm install
}

npm run build
if ($LASTEXITCODE -ne 0) { throw "electron-builder 실패 (exit code $LASTEXITCODE)" }

Write-Host ""
Write-Host "=== Build Complete! ===" -ForegroundColor Cyan
Write-Host "인스톨러 위치: $Root\dist-electron\" -ForegroundColor White
Get-ChildItem "$Root\dist-electron\*.exe" | ForEach-Object {
  Write-Host "  -> $($_.Name)" -ForegroundColor Green
}
