"""뉴스 브리핑 엔드포인트 (/api/news) — 키워드 워치 CRUD + 즉시 수집."""

from __future__ import annotations

import re

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from ...core.news import fetch_google_news
from ...core.storage import MissionStorage
from ..scheduler import compute_next_news_run, run_news_watch

router = APIRouter(prefix="/api/news", tags=["news"])

_storage: MissionStorage | None = None

_TIME_RE = re.compile(r"^([01]?\d|2[0-3]):[0-5]\d$")


def init(storage: MissionStorage) -> None:
    global _storage
    _storage = storage


def _require_storage() -> MissionStorage:
    if not _storage:
        raise HTTPException(status_code=503, detail="스토리지 미초기화")
    return _storage


class WatchCreate(BaseModel):
    keyword: str
    time: str = "08:00"           # 실행 시각 HH:MM
    days: list[int] = []          # 요일 [0..6] 월=0, 빈 배열 = 매일
    limit_count: int = 10         # 수집 기사 수 (1~10)
    notify_telegram: bool = True


class WatchUpdate(BaseModel):
    keyword: str | None = None
    time: str | None = None
    days: list[int] | None = None
    limit_count: int | None = None
    enabled: bool | None = None
    notify_telegram: bool | None = None


def _valid_days(days: list[int]) -> list[int]:
    return sorted({int(d) for d in days if 0 <= int(d) <= 6})


@router.get("/watches")
async def list_watches() -> list[dict]:
    return await _require_storage().list_news_watches()


@router.post("/watches")
async def create_watch(req: WatchCreate) -> dict:
    keyword = req.keyword.strip()
    if not keyword:
        raise HTTPException(status_code=400, detail="키워드를 입력하세요")
    if not _TIME_RE.match(req.time):
        raise HTTPException(status_code=400, detail="시간 형식은 HH:MM")
    storage = _require_storage()
    days = _valid_days(req.days)
    next_run = compute_next_news_run(req.time, days)
    wid = await storage.create_news_watch(
        keyword=keyword[:60], time_str=req.time,
        next_run_at=next_run or 0, notify_telegram=req.notify_telegram,
        days=days, limit_count=max(1, min(10, req.limit_count)),
    )
    watch = await storage.get_news_watch(wid)
    assert watch
    return watch


@router.patch("/watches/{watch_id}")
async def update_watch(watch_id: int, req: WatchUpdate) -> dict:
    storage = _require_storage()
    watch = await storage.get_news_watch(watch_id)
    if not watch:
        raise HTTPException(status_code=404, detail="워치 없음")

    fields = req.model_dump(exclude_unset=True)
    if "time" in fields and not _TIME_RE.match(fields["time"]):
        raise HTTPException(status_code=400, detail="시간 형식은 HH:MM")
    if "days" in fields:
        fields["days"] = _valid_days(fields["days"] or [])
    # 시간/요일/재활성화 변경 시 다음 실행 시각 재계산
    if "time" in fields or "days" in fields or fields.get("enabled"):
        fields["next_run_at"] = compute_next_news_run(
            fields.get("time", watch["time"]),
            fields.get("days", watch.get("days")),
        )
    if "keyword" in fields:
        fields["keyword"] = fields["keyword"].strip()[:60]
    if "limit_count" in fields:
        fields["limit_count"] = max(1, min(10, int(fields["limit_count"] or 10)))

    await storage.update_news_watch(watch_id, fields)
    updated = await storage.get_news_watch(watch_id)
    assert updated
    return updated


@router.delete("/watches/{watch_id}")
async def delete_watch(watch_id: int) -> dict:
    storage = _require_storage()
    if not await storage.get_news_watch(watch_id):
        raise HTTPException(status_code=404, detail="워치 없음")
    await storage.delete_news_watch(watch_id)
    return {"deleted": watch_id}


@router.post("/watches/{watch_id}/fetch")
async def fetch_now(watch_id: int) -> dict:
    """즉시 수집 — 결과 저장 + (알림 켜져 있으면) 텔레그램 발송 + items 반환."""
    storage = _require_storage()
    watch = await storage.get_news_watch(watch_id)
    if not watch:
        raise HTTPException(status_code=404, detail="워치 없음")
    items = await run_news_watch(watch, storage)
    return {"keyword": watch["keyword"], "items": items}


@router.get("/preview")
async def preview(q: str, limit: int = 10) -> dict:
    """키워드 등록 전 미리보기 — 저장·알림 없이 수집만."""
    q = q.strip()
    if not q:
        raise HTTPException(status_code=400, detail="키워드를 입력하세요")
    items = await fetch_google_news(q, limit=min(limit, 20))
    return {"keyword": q, "items": items}
