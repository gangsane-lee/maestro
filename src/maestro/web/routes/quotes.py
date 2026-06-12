"""관심종목 시세 엔드포인트 (/api/quotes) — 워치 CRUD + 일괄 시세."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from ...core.quotes import fetch_quotes, normalize_symbol
from ...core.storage import MissionStorage

router = APIRouter(prefix="/api/quotes", tags=["quotes"])

_storage: MissionStorage | None = None


def init(storage: MissionStorage) -> None:
    global _storage
    _storage = storage


def _require_storage() -> MissionStorage:
    if not _storage:
        raise HTTPException(status_code=503, detail="스토리지 미초기화")
    return _storage


class WatchCreate(BaseModel):
    symbol: str   # '005930', 'AAPL', 'BTC-USD' 등
    label: str | None = None


@router.get("")
async def quotes() -> dict:
    """등록된 관심종목 전체의 현재 시세 (10분 캐시)."""
    storage = _require_storage()
    watches = await storage.list_ticker_watches()
    if not watches:
        return {"items": []}
    symbols = [w["symbol"] for w in watches]
    quotes_list = await fetch_quotes(symbols)
    by_symbol = {q["symbol"].split(".")[0]: q for q in quotes_list} | {
        q["symbol"]: q for q in quotes_list
    }
    items = []
    for w in watches:
        q = by_symbol.get(w["symbol"]) or by_symbol.get(w["symbol"].split(".")[0]) or {}
        items.append({**w, **q, "label": w.get("label") or q.get("name") or w["symbol"]})
    return {"items": items}


@router.post("/watches")
async def create_watch(req: WatchCreate) -> dict:
    symbol = normalize_symbol(req.symbol)
    if not symbol:
        raise HTTPException(status_code=400, detail="심볼을 입력하세요")
    storage = _require_storage()
    # 등록 전 시세 확인 — 못 찾는 심볼은 거절 (오타 방지)
    found = await fetch_quotes([symbol])
    if not found or found[0].get("error"):
        raise HTTPException(status_code=400, detail=f"시세를 찾을 수 없음: {symbol}")
    quote = found[0]
    wid = await storage.create_ticker_watch(
        symbol=quote["symbol"],  # .KQ 폴백 결과 반영
        label=(req.label or quote.get("name") or "").strip()[:40] or None,
    )
    return {"id": wid, **quote}


@router.delete("/watches/{watch_id}")
async def delete_watch(watch_id: int) -> dict:
    await _require_storage().delete_ticker_watch(watch_id)
    return {"deleted": watch_id}


class ReorderRequest(BaseModel):
    ids: list[int]   # 원하는 순서대로의 watch id 목록


@router.post("/watches/reorder")
async def reorder_watches(req: ReorderRequest) -> dict:
    await _require_storage().reorder_ticker_watches(req.ids)
    return {"ok": True, "count": len(req.ids)}


__all__ = ["router", "init"]
