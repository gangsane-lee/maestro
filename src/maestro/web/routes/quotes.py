"""관심종목 시세 엔드포인트 (/api/quotes) — 워치 CRUD + 일괄 시세 + 검색 프리뷰.

증권 '관심종목' 탭: 섹터별로 묶어 표로 비교. 종목마다 장(국장/미장)·장상태(정규장/프리장)·
현재가·등락%을 보여주고, 사용자가 섹터를 지정한다.
"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from fastapi import Query

from ...core.quotes import fetch_quotes, normalize_symbol
from ...core.storage import MissionStorage
from ...core.tickers import kr_name, resolve_kr, ticker_display

router = APIRouter(prefix="/api/quotes", tags=["quotes"])

_storage: MissionStorage | None = None


def init(storage: MissionStorage) -> None:
    global _storage
    _storage = storage


def _require_storage() -> MissionStorage:
    if not _storage:
        raise HTTPException(status_code=503, detail="스토리지 미초기화")
    return _storage


def _resolve_symbol(raw: str) -> str:
    """국장: 한글 회사명/별칭/코드 모두 허용(예: '삼성전자'→005930.KS). 그 외는 심볼 정규화."""
    code, _ = resolve_kr(raw)
    return f"{code}.KS" if code else normalize_symbol(raw)


def _display_label(symbol: str, name: str | None, fallback_label: str | None = None) -> str:
    """국장은 한글명 매핑 우선, 없으면 사용자 라벨/시세명 폴백."""
    return kr_name(symbol) or fallback_label or name or symbol


class WatchCreate(BaseModel):
    symbol: str   # '005930', 'AAPL', 'BTC-USD', '삼성전자' 등
    label: str | None = None
    sector: str | None = None


@router.get("")
async def quotes(symbols: str = Query(default="")) -> dict:
    """관심종목 시세.

    - symbols 미지정: 메타데이터만(시세 호출 없음) — 사이드바/그룹용. 야후 부하 0.
    - symbols 지정(쉼표): 그 심볼만 실시간 시세 조회 — 화면에 띄운 섹터만 호출해 과부하 방지.
    """
    storage = _require_storage()
    watches = await storage.list_ticker_watches()
    if not watches:
        return {"items": []}

    want = {s.strip() for s in symbols.split(",") if s.strip()} if symbols else None

    # symbols 지정 시 해당 워치만 실시간 시세 조회
    quote_by: dict[str, dict] = {}
    if want:
        target = [w["symbol"] for w in watches if w["symbol"] in want]
        if target:
            qs = await fetch_quotes(target)
            quote_by = {q["symbol"].split(".")[0]: q for q in qs} | {q["symbol"]: q for q in qs}

    items = []
    for w in watches:
        q = quote_by.get(w["symbol"]) or quote_by.get(w["symbol"].split(".")[0]) or {}
        name, market = ticker_display(w["symbol"])
        merged = {**q, **w}  # 워치 필드(sector·label) 우선
        merged["label"] = _display_label(w["symbol"], q.get("name"), w.get("label"))
        merged["sector"] = w.get("sector") or "기타"
        merged.setdefault("ticker", w["symbol"].split(".")[0])
        merged.setdefault("market", market or merged.get("market"))
        items.append(merged)
    return {"items": items}


@router.get("/preview")
async def preview(symbol: str) -> dict:
    """검색 프리뷰 — 등록 없이 종목 정보 요약만 반환(추가/취소 결정용)."""
    sym = _resolve_symbol(symbol)
    if not sym:
        raise HTTPException(status_code=400, detail="심볼을 입력하세요")
    found = await fetch_quotes([sym])
    if not found or found[0].get("error"):
        raise HTTPException(status_code=404, detail=f"시세를 찾을 수 없음: {sym}")
    q = found[0]
    q["label"] = _display_label(q["symbol"], q.get("name"))
    return q


@router.post("/watches")
async def create_watch(req: WatchCreate) -> dict:
    symbol = _resolve_symbol(req.symbol)
    if not symbol:
        raise HTTPException(status_code=400, detail="심볼을 입력하세요")
    storage = _require_storage()
    # 등록 전 시세 확인 — 못 찾는 심볼은 거절 (오타 방지)
    found = await fetch_quotes([symbol])
    if not found or found[0].get("error"):
        raise HTTPException(status_code=400, detail=f"시세를 찾을 수 없음: {symbol}")
    quote = found[0]
    sector = (req.sector or quote.get("sector") or "기타").strip()[:30] or "기타"
    wid = await storage.create_ticker_watch(
        symbol=quote["symbol"],  # .KQ 폴백 결과 반영
        label=(req.label or quote.get("name") or "").strip()[:40] or None,
        sector=sector,
    )
    return {"id": wid, "sector": sector, **quote}


class WatchUpdate(BaseModel):
    sector: str | None = None
    label: str | None = None


@router.patch("/watches/{watch_id}")
async def update_watch(watch_id: int, req: WatchUpdate) -> dict:
    fields = {k: v for k, v in req.model_dump(exclude_unset=True).items() if v is not None}
    await _require_storage().update_ticker_watch(watch_id, fields)
    return {"ok": True, "id": watch_id}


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
