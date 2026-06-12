"""로컬 시스템 연동 엔드포인트 (/api/system).

웹 버전(launcher — Edge 앱 모드)에서 Electron IPC를 대체한다.
서버 기본 바인딩이 127.0.0.1(run() 기본값·서비스 스크립트 모두)이므로
로컬 사용자만 호출 가능 — --host를 바꿀 경우 이 라우트의 노출에 주의.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

router = APIRouter(prefix="/api/system", tags=["system"])


class OpenPathRequest(BaseModel):
    path: str


@router.post("/open-path")
async def open_path(req: OpenPathRequest) -> dict:
    """파일이면 탐색기에서 선택 표시, 폴더면 폴더 열기 (Electron openPath 대체)."""
    p = Path(req.path.strip().strip('"'))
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


__all__ = ["router"]
