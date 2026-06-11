"""플랜 사용량 엔드포인트 — 로컬 비용 집계 + Claude 계정 한도 연동."""

from __future__ import annotations

import os
from datetime import datetime, timedelta

from fastapi import APIRouter

from ...core.claude_usage import fetch_account_usage
from ...core.storage import MissionStorage

router = APIRouter(prefix="/api/usage", tags=["usage"])

_storage: MissionStorage | None = None

PLAN_NAME = os.getenv("PLAN_NAME", "Max")
PLAN_MULTIPLIER = os.getenv("PLAN_MULTIPLIER", "20x")
DAILY_LIMIT_USD = float(os.getenv("DAILY_LIMIT_USD", "50.0"))


def init(storage: MissionStorage) -> None:
    global _storage
    _storage = storage


@router.get("")
async def get_usage() -> dict:
    stats = {"count": 0, "cost": 0.0}
    if _storage:
        try:
            stats = await _storage.get_today_stats()
        except Exception:
            pass

    used_cost = stats["cost"]
    used_pct = min(100, round(used_cost / DAILY_LIMIT_USD * 100)) if DAILY_LIMIT_USD > 0 else 0

    now = datetime.now()
    tomorrow = (now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    reset_secs = int((tomorrow - now).total_seconds())
    h, rem = divmod(reset_secs, 3600)
    m = rem // 60
    reset_str = f"{h}시간 {m}분 후 재설정" if h > 0 else f"{m}분 후 재설정"

    # Claude 계정 실사용량 한도 (claude.ai 설정 화면과 동일 수치).
    # 실패해도 로컬 집계 응답은 그대로 — account.available=False로 강등.
    account = await fetch_account_usage()

    # 계정 연동이 되면 플랜명은 실제 rateLimitTier에서 가져온 값을 우선.
    plan = account.get("plan") or PLAN_NAME if account.get("available") else PLAN_NAME

    return {
        "plan": plan,
        "multiplier": PLAN_MULTIPLIER,
        "used_cost_usd": round(used_cost, 4),
        "limit_usd": DAILY_LIMIT_USD,
        "used_pct": used_pct,
        "mission_count": stats["count"],
        "reset_str": reset_str,
        "reset_seconds": reset_secs,
        "account": account,
    }
