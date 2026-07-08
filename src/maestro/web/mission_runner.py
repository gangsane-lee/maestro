"""MissionRunner — FastAPI 라우터와 Commander 사이의 얇은 application layer.

책임:
- mission_id / trace_id 발급
- DB draft 삽입 + background task spawn
- telemetry context bind (mission_id, trace_id가 모든 로그에 자동 부착)
- 동시 미션 semaphore (기본 4, `MAX_CONCURRENT_MISSIONS` 환경변수로 override)
"""

from __future__ import annotations

import asyncio
import uuid

import structlog

from ..core import config
from ..core.storage import MissionStorage
from ..core.telemetry import bind_context, new_trace_id
from .ws import register_task

logger = structlog.get_logger()


# 동시 미션 상한 — 마스터 설정 MAX_CONCURRENT_MISSIONS. 8GB RAM 보호를 위해 기본 3
# (실제 메모리 바인딩 제약은 MAX_CONCURRENT_AGENTS 서브프로세스 캡이며, 이와 정렬).
# 한 사용자의 다중 탭 + claude CLI 동시 spawn 자원 보호.
_semaphore: asyncio.Semaphore | None = None


def _get_semaphore() -> asyncio.Semaphore:
    """이벤트 루프 안에서 lazy init — import 시점에 루프가 없을 수 있음."""
    global _semaphore
    if _semaphore is None:
        _semaphore = asyncio.Semaphore(config.max_concurrent_missions())
    return _semaphore


# ── 대기열 가시화 (v5) — mission_id → 미션 미리보기 ─────────────────────────
_running: dict[str, str] = {}
_waiting: dict[str, str] = {}


def get_queue_state() -> dict:
    """현재 실행/대기 미션 스냅샷 — GET /api/stats/queue가 노출."""
    return {
        "max_concurrent": config.max_concurrent_missions(),
        "running": [{"mission_id": k, "preview": v} for k, v in _running.items()],
        "waiting": [{"mission_id": k, "preview": v} for k, v in _waiting.items()],
    }


def search_load() -> int:
    """인터랙티브 검색 부하 = 실행 중 미션 수 + 메모리북 분석 수(합산 동시성 제한용)."""
    from ..core.load import mb_inflight
    return len(_running) + mb_inflight()


def search_cap() -> int:
    """합산 동시 검색 상한 — 설정 단일화(config.py) 이후에도 남아 있던
    구 상수(_MAX_CONCURRENT) 참조가 NameError로 /health·메모리북 분석을 죽이던 버그 수정."""
    return config.max_concurrent_missions()


async def insert_draft_if_possible(
    storage: MissionStorage,
    mission: str,
    started_at: float,
    model: str | None,
    effort: str | None,
    trace_id: str | None = None,
    source: str = "web",
    working_dir: str | None = None,
) -> int | None:
    """DB draft 삽입 — 실패해도 미션 진행은 막지 않음."""
    try:
        return await storage.insert_mission_draft(
            mission=mission,
            started_at=started_at,
            model=model,
            effort=effort or "ultracode",
            trace_id=trace_id,
            source=source,
            working_dir=working_dir,
        )
    except Exception as exc:
        logger.warning("draft_insert_failed", error=str(exc))
        return None


def issue_mission_id() -> str:
    return str(uuid.uuid4())


async def spawn_mission(
    mission_id: str,
    trace_id: str,
    bg_coro_factory,
    mission_preview: str = "",
) -> asyncio.Task:
    """background task를 생성하고 telemetry context로 감싼다.

    `bg_coro_factory(): Awaitable` — semaphore 안에서 실행될 코루틴을 만든다.
    """
    sem = _get_semaphore()
    preview = mission_preview[:80]

    async def _wrapped() -> None:
        # Phase 4: semaphore 대기·획득 가시화 — 대기열 길이 디버깅 용이.
        if sem.locked():
            logger.info(
                "mission_runner_waiting",
                mission_id=mission_id,
                trace_id=trace_id,
                max_concurrent=config.max_concurrent_missions(),
            )
        _waiting[mission_id] = preview
        try:
            async with sem:
                _waiting.pop(mission_id, None)
                _running[mission_id] = preview
                with bind_context(mission_id=mission_id, trace_id=trace_id):
                    logger.info(
                        "mission_runner_start",
                        mission_id=mission_id,
                        trace_id=trace_id,
                        max_concurrent=config.max_concurrent_missions(),
                    )
                    try:
                        await bg_coro_factory()
                    finally:
                        logger.info("mission_runner_end", mission_id=mission_id, trace_id=trace_id)
        finally:
            _waiting.pop(mission_id, None)
            _running.pop(mission_id, None)

    task = asyncio.create_task(_wrapped())
    register_task(mission_id, task)
    return task


__all__ = [
    "insert_draft_if_possible",
    "issue_mission_id",
    "spawn_mission",
    "new_trace_id",
]
