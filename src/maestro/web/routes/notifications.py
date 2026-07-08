"""알림 엔드포인트 (/api/notifications) — 전역 알림 로그 + 카테고리 on/off + 텔레그램 채팅 기록.

작업(정기 스냅샷·뉴스 수집·채팅·메모리북 등)이 끝나면 storage.notify()로 적재되고,
히스토리 '알림함' 탭이 여기서 조회한다. Admin '알림 설정'이 on/off 설정을 토글한다.
"""

from __future__ import annotations

import json

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from ...core import config
from ...core.storage import MissionStorage

router = APIRouter(prefix="/api/notifications", tags=["notifications"])

_storage: MissionStorage | None = None

# 카테고리 정의 (Admin 토글 + 기본값). 모두 기본 on.
NOTIFY_CATEGORIES: list[dict] = [
    {"key": "snapshot", "label": "정기 스냅샷", "desc": "증권·자산 자동 스냅샷 완료"},
    {"key": "news", "label": "뉴스 수집", "desc": "뉴스 브리핑·수동 서칭 완료"},
    {"key": "breaking", "label": "속보", "desc": "긴급 헤드라인 감지"},
    {"key": "chat", "label": "텔레그램 채팅", "desc": "채팅 미션 실행 완료"},
    {"key": "memorybook", "label": "메모리북", "desc": "메모 저장·철회"},
    {"key": "schedule", "label": "예약 미션", "desc": "예약 미션 실행 완료"},
]


def init(storage: MissionStorage) -> None:
    global _storage
    _storage = storage


def _require_storage() -> MissionStorage:
    if not _storage:
        raise HTTPException(status_code=503, detail="스토리지 미초기화")
    return _storage


@router.get("")
async def list_notifications(
    category: str = Query(default=""), limit: int = Query(default=100, le=500),
    offset: int = Query(default=0),
) -> dict:
    rows = await _require_storage().list_notifications(limit=limit, offset=offset, category=category)
    return {"items": rows}


@router.get("/unread-count")
async def unread_count() -> dict:
    return {"count": await _require_storage().count_unread_notifications()}


class ReadRequest(BaseModel):
    ids: list[int] | None = None   # None이면 전체 읽음


@router.post("/read")
async def mark_read(req: ReadRequest) -> dict:
    n = await _require_storage().mark_notifications_read(req.ids)
    return {"ok": True, "updated": n}


@router.delete("/{notif_id}")
async def delete_notification(notif_id: int) -> dict:
    n = await _require_storage().delete_notification(notif_id)
    return {"deleted": notif_id if n else 0}


# ── 카테고리 on/off 설정 ────────────────────────────────────────────────────────

@router.get("/settings")
async def get_settings() -> dict:
    """카테고리별 on/off (미설정은 기본 on=True)."""
    storage = _require_storage()
    out = []
    for c in NOTIFY_CATEGORIES:
        v = await storage.get_setting(f"notify_{c['key']}")
        out.append({**c, "enabled": v != "0"})
    return {"categories": out}


class SettingUpdate(BaseModel):
    key: str
    enabled: bool


@router.put("/settings")
async def set_setting(req: SettingUpdate) -> dict:
    if req.key not in {c["key"] for c in NOTIFY_CATEGORIES}:
        raise HTTPException(status_code=400, detail="알 수 없는 알림 카테고리")
    await _require_storage().set_setting(f"notify_{req.key}", "1" if req.enabled else "0")
    return {"ok": True, "key": req.key, "enabled": req.enabled}


# ── 텔레그램 채팅 기록 ──────────────────────────────────────────────────────────

@router.get("/chat")
async def chat_history(limit: int = Query(default=200, le=1000)) -> dict:
    """텔레그램 대화 맥락(ContextStore JSON)을 시간순 평탄화해 반환."""
    path = config.data_dir() / "telegram_context.json"
    if not path.exists():
        return {"items": []}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return {"items": []}
    items: list[dict] = []
    for chat_id, msgs in (data.items() if isinstance(data, dict) else []):
        for m in (msgs or []):
            items.append({
                "chat_id": chat_id,
                "role": m.get("role", ""),
                "text": m.get("text", ""),
                "ts": m.get("ts", 0),
            })
    items.sort(key=lambda x: x.get("ts") or 0, reverse=True)
    return {"items": items[:limit]}


__all__ = ["router", "init", "NOTIFY_CATEGORIES"]
