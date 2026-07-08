"""대시보드 통계 엔드포인트."""

from __future__ import annotations

import time

from fastapi import APIRouter, HTTPException

from ...core.storage import MissionStorage
from ..mission_runner import get_queue_state
from ..schemas import DailyStatsSchema, StatsSchema

router = APIRouter(prefix="/api/stats", tags=["stats"])

_storage: MissionStorage | None = None
_started_at: float | None = None


def init(storage: MissionStorage) -> None:
    global _storage
    _storage = storage


def mark_started() -> None:
    """lifespan 시작 시각 기록 — /health의 uptime 계산용."""
    global _started_at
    _started_at = time.time()


@router.get("/queue")
async def queue_state() -> dict:
    """미션 대기열 스냅샷 — 동시 실행 한도 초과로 대기 중인 미션 가시화 (v5)."""
    return get_queue_state()


@router.get("/health")
async def health_state() -> dict:
    """시스템 헬스 — 백엔드 uptime·텔레그램 봇·스케줄러·디스크/RAM.

    'API는 200인데 에이전트 실행 전멸' 같은 장애를 대시보드에서 조기 감지하기 위함.
    """
    import shutil

    from ...telegram.bot import is_polling
    from ..mission_runner import search_cap, search_load
    from ..scheduler import scheduler_alive

    disk = shutil.disk_usage("C:\\")
    return {
        "uptime_sec": int(time.time() - _started_at) if _started_at else 0,
        "telegram": is_polling(),
        "scheduler": scheduler_alive(),
        "queue": get_queue_state(),
        "search_load": search_load(),   # 채팅+메모리북 합산 동시 검색 수
        "search_cap": search_cap(),
        "system": {
            "disk_free_gb": round(disk.free / 1e9, 1),
            "disk_total_gb": round(disk.total / 1e9, 1),
            "ram_used_pct": _ram_used_pct(),
        },
    }


def _ram_used_pct() -> float | None:
    """Windows 전역 메모리 사용률 (ctypes — 의존성 없음)."""
    import ctypes

    class _MEMSTAT(ctypes.Structure):
        _fields_ = [
            ("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
            ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
            ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
            ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
            ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
        ]

    try:
        stat = _MEMSTAT()
        stat.dwLength = ctypes.sizeof(stat)
        ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat))
        return float(stat.dwMemoryLoad)
    except Exception:
        return None


@router.get("/active")
async def active_state() -> dict:
    """지금 실행 중인 에이전트 — 입력 경로(웹/텔레그램/예약) 무관 글로벌 스냅샷.

    프런트가 폴링해 대시보드 오피스·헤더 상태바를 외부발 미션과 동기화한다.
    """
    from ...core.activity import active_agents
    return {"agents": active_agents(), "queue": get_queue_state()}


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
        # 성공률: 최근 1000개 기준 SQL 집계 — 미션 원문 TEXT 1000행 로드 회피
        success_rate = await _storage.success_rate_recent(limit=1000)

    # 최근 7일 일별 집계 — SQL WHERE로 필터링 후 Python 집계
    cutoff = time.time() - 7 * 86400
    week_rows = await _storage.recent_missions_since(cutoff)
    agent_stats = await _storage.agent_stats_since(cutoff)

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
        agent_stats=agent_stats,
    )
