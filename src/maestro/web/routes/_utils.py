"""라우트 공통 유틸리티."""

from __future__ import annotations

from pathlib import Path

from fastapi import HTTPException


def resolve_working_dir(requested: str | None, base: Path) -> Path:
    """요청된 working_dir이 base 하위인지 검증 후 반환한다.

    Path Traversal 방어: ../../../ 같은 상위 경로 탈출을 차단.
    """
    if not requested:
        return base
    p = (base / requested).resolve()
    try:
        p.relative_to(base.resolve())
    except ValueError:
        raise HTTPException(status_code=400, detail="허용되지 않는 작업 디렉토리입니다.")
    p.mkdir(parents=True, exist_ok=True)
    return p
