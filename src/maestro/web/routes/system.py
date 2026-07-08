"""로컬 시스템 연동 엔드포인트 (/api/system).

웹 버전(launcher — Edge 앱 모드)에서 Electron IPC를 대체한다.
서버 기본 바인딩이 127.0.0.1(run() 기본값·서비스 스크립트 모두)이므로
로컬 사용자만 호출 가능 — --host를 바꿀 경우 이 라우트의 노출에 주의.
"""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel

from ...core import config

router = APIRouter(prefix="/api/system", tags=["system"])

# 결과물 인라인 표시용으로 제공 가능한 확장자(차트 이미지·텍스트류만)
_SERVE_SUFFIXES = {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg",
    ".csv", ".txt", ".md", ".json", ".html",
}


def _serve_roots() -> list[Path]:
    """파일 제공을 허용하는 루트(워크스페이스·데이터). 마스터 설정 기준, cwd 무관."""
    roots: list[Path] = []
    for getter in (config.workspace_dir, config.data_dir):
        try:
            roots.append(getter())
        except OSError:
            pass
    return roots


def _within(p: Path, root: Path) -> bool:
    try:
        p.relative_to(root)
        return True
    except ValueError:
        return False


def _find_chrome() -> str | None:
    """설치된 Chrome 실행 파일 경로 탐색 (Windows). 없으면 None.

    1) 레지스트리 App Paths(설치 시 Chrome이 등록 — 가장 정확) →
    2) PATH(shutil.which) → 3) 표준 설치 경로 순으로 탐색.
    """
    # 1) 레지스트리 App Paths\chrome.exe (HKCU 우선, 없으면 HKLM)
    try:
        import winreg
        for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
            try:
                with winreg.OpenKey(hive, r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe") as k:
                    path, _ = winreg.QueryValueEx(k, None)
                    if path and os.path.isfile(path):
                        return path
            except OSError:
                continue
    except ImportError:
        pass
    # 2) PATH
    import shutil
    for name in ("chrome", "chrome.exe", "googlechrome"):
        w = shutil.which(name)
        if w and os.path.isfile(w):
            return w
    # 3) 표준 설치 경로
    candidates = [
        os.path.join(os.environ.get("ProgramFiles", r"C:\Program Files"), r"Google\Chrome\Application\chrome.exe"),
        os.path.join(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"), r"Google\Chrome\Application\chrome.exe"),
        os.path.join(os.environ.get("LOCALAPPDATA", ""), r"Google\Chrome\Application\chrome.exe"),
    ]
    for c in candidates:
        if c and os.path.isfile(c):
            return c
    return None


class OpenExternalRequest(BaseModel):
    url: str


@router.post("/open-external")
async def open_external(req: OpenExternalRequest) -> dict:
    """외부 링크(뉴스 기사 등)를 Chrome 브라우저로 연다.

    Chrome이 없으면 OS 기본 브라우저로 폴백. http/https URL만 허용 —
    127.0.0.1 바인딩이라 로컬 전용이지만 스킴 화이트리스트로 추가 방어.
    """
    url = req.url.strip()
    if not (url.startswith("http://") or url.startswith("https://")):
        raise HTTPException(status_code=400, detail="http/https URL만 허용됩니다")
    chrome = _find_chrome()
    try:
        if chrome:
            subprocess.Popen([chrome, url])
            return {"opened": url, "browser": "chrome"}
        os.startfile(url)  # type: ignore[attr-defined]  # 기본 브라우저 폴백
        return {"opened": url, "browser": "default"}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"브라우저 열기 실패: {exc}")


class OpenPathRequest(BaseModel):
    path: str


@router.post("/open-path")
async def open_path(req: OpenPathRequest) -> dict:
    """파일이면 탐색기에서 선택 표시, 폴더면 폴더 열기 (Electron openPath 대체).

    serve_file과 동일하게 허용 루트(워크스페이스·데이터) 안의 경로만 연다 —
    외부 노출(--host 변경) 시 임의 경로 탐색기 오픈/정보 노출을 차단.
    """
    p = Path(req.path.strip().strip('"')).resolve()
    if not any(_within(p, r) for r in _serve_roots()):
        raise HTTPException(status_code=403, detail="허용된 디렉토리 밖의 경로")
    if not p.exists():
        raise HTTPException(status_code=404, detail=f"경로 없음: {p}")
    try:
        if p.is_dir():
            subprocess.Popen(["explorer", str(p)])
        else:
            subprocess.Popen(["explorer", "/select,", str(p)])
        return {"opened": str(p)}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"열기 실패: {exc}")


@router.get("/file")
async def serve_file(path: str = Query(...)) -> FileResponse:
    """워크스페이스/데이터 하위 파일을 인라인 제공 — 채팅 결과의 차트 PNG 등 표시용.

    Path Traversal 방어: resolve 후 허용 루트(워크스페이스·데이터) 안에 있어야 하며,
    화이트리스트 확장자만 허용. 127.0.0.1 바인딩이라 로컬 전용.
    """
    p = Path(path.strip().strip('"')).resolve()
    if p.suffix.lower() not in _SERVE_SUFFIXES:
        raise HTTPException(status_code=415, detail="허용되지 않는 파일 형식")
    if not any(_within(p, r) for r in _serve_roots()):
        raise HTTPException(status_code=403, detail="허용된 디렉토리 밖의 경로")
    if not p.is_file():
        raise HTTPException(status_code=404, detail="파일 없음")
    return FileResponse(str(p))


__all__ = ["router"]
