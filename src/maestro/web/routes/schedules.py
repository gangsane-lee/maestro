"""예약 미션 CRUD 엔드포인트 (/api/schedules) — v5 신설, 기존 계약에 추가만."""

from __future__ import annotations

import time

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from ...core.storage import MissionStorage
from ..scheduler import _run_scheduled, _spawn, compute_next_run

router = APIRouter(prefix="/api/schedules", tags=["schedules"])

_storage: MissionStorage | None = None


def init(storage: MissionStorage) -> None:
    global _storage
    _storage = storage


class ScheduleCreate(BaseModel):
    name: str
    mission: str
    schedule_type: str            # 'daily' | 'weekly' | 'interval'
    schedule_value: dict          # {"time":"08:00"} | {"dow":0,"time":"08:00"} | {"minutes":60}
    working_dir: str | None = None
    model: str | None = None
    effort: str | None = None
    notify_telegram: bool = True


class ScheduleUpdate(BaseModel):
    name: str | None = None
    mission: str | None = None
    schedule_type: str | None = None
    schedule_value: dict | None = None
    enabled: bool | None = None
    working_dir: str | None = None
    model: str | None = None
    effort: str | None = None
    notify_telegram: bool | None = None


def _require_storage() -> MissionStorage:
    if not _storage:
        raise HTTPException(status_code=503, detail="스토리지 미초기화")
    return _storage


@router.get("")
async def list_schedules() -> list[dict]:
    return await _require_storage().list_schedules()


@router.post("")
async def create_schedule(req: ScheduleCreate) -> dict:
    if req.schedule_type not in ("daily", "weekly", "interval"):
        raise HTTPException(status_code=400, detail="schedule_type은 daily/weekly/interval 중 하나")
    next_run = compute_next_run(req.schedule_type, req.schedule_value)
    if next_run is None:
        raise HTTPException(status_code=400, detail="schedule_value 형식 오류")
    storage = _require_storage()
    sid = await storage.create_schedule(
        name=req.name.strip()[:80] or "이름 없음",
        mission=req.mission.strip(),
        schedule_type=req.schedule_type,
        schedule_value=req.schedule_value,
        next_run_at=next_run,
        working_dir=req.working_dir,
        model=req.model,
        effort=req.effort,
        notify_telegram=req.notify_telegram,
    )
    sched = await storage.get_schedule(sid)
    assert sched
    return sched


@router.patch("/{schedule_id}")
async def update_schedule(schedule_id: int, req: ScheduleUpdate) -> dict:
    storage = _require_storage()
    sched = await storage.get_schedule(schedule_id)
    if not sched:
        raise HTTPException(status_code=404, detail="스케줄 없음")

    fields = req.model_dump(exclude_unset=True)
    # 주기 변경 시 다음 실행 시각 재계산
    if "schedule_type" in fields or "schedule_value" in fields:
        stype = fields.get("schedule_type", sched["schedule_type"])
        svalue = fields.get("schedule_value", sched["schedule_value"])
        next_run = compute_next_run(stype, svalue)
        if next_run is None:
            raise HTTPException(status_code=400, detail="schedule 형식 오류")
        fields["next_run_at"] = next_run
    # 재활성화 시 next_run_at이 과거면 재계산
    if fields.get("enabled") and (sched["next_run_at"] or 0) < time.time():
        fields["next_run_at"] = compute_next_run(
            fields.get("schedule_type", sched["schedule_type"]),
            fields.get("schedule_value", sched["schedule_value"]),
        )

    await storage.update_schedule(schedule_id, fields)
    updated = await storage.get_schedule(schedule_id)
    assert updated
    return updated


@router.delete("/{schedule_id}")
async def delete_schedule(schedule_id: int) -> dict:
    storage = _require_storage()
    if not await storage.get_schedule(schedule_id):
        raise HTTPException(status_code=404, detail="스케줄 없음")
    await storage.delete_schedule(schedule_id)
    return {"deleted": schedule_id}


@router.post("/{schedule_id}/run")
async def run_now(schedule_id: int) -> dict:
    """즉시 1회 실행 (스케줄 주기는 건드리지 않음)."""
    sched = await _require_storage().get_schedule(schedule_id)
    if not sched:
        raise HTTPException(status_code=404, detail="스케줄 없음")
    # _spawn: 태스크 참조 보관 + 예외 구조화 로깅 (raw create_task는 GC가 회수해 예외 소멸)
    _spawn(_run_scheduled(sched), f"run_now:{sched['name']}")
    return {"started": schedule_id}
