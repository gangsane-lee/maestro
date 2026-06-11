"""대시보드 통계 엔드포인트."""

from __future__ import annotations

import structlog
from fastapi import APIRouter, HTTPException

from ...core.storage import MissionStorage
from ..mission_runner import get_queue_state
from ..schemas import DailyStatsSchema, StatsSchema

logger = structlog.get_logger()

router = APIRouter(prefix="/api/stats", tags=["stats"])

_storage: MissionStorage | None = None


def init(storage: MissionStorage) -> None:
    global _storage
    _storage = storage


@router.get("/queue")
async def queue_state() -> dict:
    """미션 대기열 스냅샷 — 동시 실행 한도 초과로 대기 중인 미션 가시화 (v5)."""
    return get_queue_state()


@router.get("", response_model=StatsSchema)
async def get_stats() -> StatsSchema:
    if not _storage:
        raise HTTPException(status_code=503, detail="스토리지 미초기화")

    import time
    from collections import defaultdict
    from datetime import datetime, timezone

    # DB 수준 집계 (전체 로드 불필요)
    total_cost = await _storage.total_cost()
    total = await _storage.count_missions()
    success_rate = 0.0

    if total > 0:
        # 성공률: 최근 1000개 기준 (또는 전체가 작으면 전체)
        sample = await _storage.recent_missions(limit=min(total, 1000))
        succeeded = sum(1 for r in sample if r["success"])
        success_rate = succeeded / len(sample) * 100 if sample else 0.0

    # 최근 7일 일별 집계 — SQL WHERE로 필터링 후 Python 집계
    cutoff = time.time() - 7 * 86400
    week_rows = await _storage.recent_missions_since(cutoff)

    daily: dict[str, dict] = defaultdict(lambda: {"total_cost": 0.0, "mission_count": 0})
    for r in week_rows:
        dt = datetime.fromtimestamp(r["started_at"], tz=timezone.utc)
        key = dt.strftime("%Y-%m-%d")
        daily[key]["total_cost"] += r["total_cost"]
        daily[key]["mission_count"] += 1

    daily_list = [
        DailyStatsSchema(date=k, **v)
        for k, v in sorted(daily.items())
    ]

    return StatsSchema(
        total_cost=total_cost,
        total_missions=total,
        success_rate=round(success_rate, 1),
        daily=daily_list,
    )
