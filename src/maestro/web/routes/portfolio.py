"""포트폴리오 엔드포인트 (/api/portfolio) — 보유종목 / 잔고 / 거래내역.

KIS OpenAPI가 보유종목을 응답하면 실시간 데이터를, 비어 있으면 DB의 수동
보유 목록(holdings_snapshot)을 사용하되 **현재가는 yfinance 실시간으로 갱신**한다.
보유종목은 사용자가 추가/수정/삭제할 수 있다(수량·평단가·종목정보).
"""

from __future__ import annotations

import time
from datetime import datetime
from typing import Any

import aiohttp
import structlog
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from ...core.kis_client import KISClient
from ...core.quotes import fetch_quotes, normalize_symbol, usd_krw_rate
from ...core.storage import MissionStorage

logger = structlog.get_logger()

router = APIRouter(prefix="/api/portfolio", tags=["portfolio"])


def _calc_fx(market: str | None, rate: float) -> float:
    """원화 환산 배율 — US는 환율(없으면 0), 그 외(국내)는 1.0."""
    if market == "US":
        return rate if rate else 0.0
    return 1.0

_storage: MissionStorage | None = None
_kis: KISClient | None = None


def init(storage: MissionStorage, kis: KISClient) -> None:
    global _storage, _kis
    _storage = storage
    _kis = kis


def _require_storage() -> MissionStorage:
    if not _storage:
        raise HTTPException(status_code=503, detail="스토리지 미초기화")
    return _storage


# ── 실시간 시세로 보유종목 보강 ────────────────────────────────────────────────


async def _enrich_with_live(
    rows: list[dict[str, Any]], rate: float = 0.0
) -> list[dict[str, Any]]:
    """DB 보유종목의 현재가를 yfinance 실시간 시세로 덮어쓰고 손익 재계산.

    avg_price는 종목 통화 기준(KR=원, US=USD)으로 저장돼 있다고 가정.
    rate(USD/KRW)가 주어지면 원화 환산 평가액(eval_amount_krw)·섹터를 함께 채운다.
    """
    if not rows:
        return rows
    symbols = [r["symbol"] for r in rows]
    quotes = await fetch_quotes(symbols)
    by_sym = {q["symbol"]: q for q in quotes}
    by_base = {q["symbol"].split(".")[0]: q for q in quotes}

    out: list[dict[str, Any]] = []
    for r in rows:
        q = by_sym.get(r["symbol"]) or by_base.get(str(r["symbol"]).split(".")[0])
        item = dict(r)
        qty = float(r.get("quantity") or 0)
        avg = float(r.get("avg_price") or 0)
        if q and not q.get("error") and q.get("price"):
            price = float(q["price"])
            item["current_price"] = round(price, 4)
            item["eval_amount"] = round(price * qty, 2)
            item["eval_pnl"] = round((price - avg) * qty, 2)
            item["pnl_rate"] = round((price - avg) / avg * 100, 2) if avg else 0.0
            item["market_label"] = q.get("market_label")
            item["sector"] = q.get("sector") or "기타"
            item["live"] = True
        else:
            item["sector"] = item.get("sector") or "기타"
            item["live"] = False
        # 원화 환산 평가액 (차트·총액 공통 기준)
        fx = _calc_fx(item.get("market"), rate)
        item["eval_amount_krw"] = round(float(item.get("eval_amount") or 0) * fx, 0)
        out.append(item)
    return out


async def _balance_live(holdings: list[dict[str, Any]]) -> dict[str, Any]:
    """보유종목(실시간 보강)으로 잔고 요약 집계 — US는 USD/KRW로 원화 환산."""
    rate = await usd_krw_rate() or 0.0
    eval_krw = 0.0
    purchase_krw = 0.0
    for h in holdings:
        qty = float(h.get("quantity") or 0)
        avg = float(h.get("avg_price") or 0)
        cur = float(h.get("current_price") or 0)
        fx = _calc_fx(h.get("market"), rate)
        eval_krw += cur * qty * fx
        purchase_krw += avg * qty * fx
    pnl = eval_krw - purchase_krw
    return {
        "total_deposit": round(eval_krw, 0),
        "eval_amount": round(eval_krw, 0),
        "eval_pnl": round(pnl, 0),
        "pnl_rate": round(pnl / purchase_krw * 100, 2) if purchase_krw else 0.0,
        "purchase_amount": round(purchase_krw, 0),
        "usd_krw": rate,
    }


async def _db_trades(storage: MissionStorage) -> list[dict[str, Any]]:
    if not storage._conn:
        return []
    async with storage._conn.execute(
        "SELECT symbol, name, market, side, quantity, price, amount, traded_at, memo"
        " FROM trades ORDER BY traded_at DESC LIMIT 100"
    ) as cur:
        cols = [d[0] for d in cur.description]
        return [dict(zip(cols, row)) for row in await cur.fetchall()]


# ── 조회 엔드포인트 ────────────────────────────────────────────────────────────


@router.get("/holdings")
async def get_holdings() -> dict:
    """보유종목 — KIS 실시간 우선, 비면 DB 수동목록 + yfinance 실시간 현재가."""
    storage = _require_storage()

    items: list[dict[str, Any]] = []
    if _kis is not None:
        items = await _kis.get_holdings()
    if items:
        return {"items": items, "source": "live"}

    rate = await usd_krw_rate() or 0.0
    rows = await storage.list_holdings()
    enriched = await _enrich_with_live(rows, rate)
    return {"items": enriched, "source": "manual", "usd_krw": rate}


# 시장 지수 — 섹터(그룹)별. (그룹키, 라벨, [(표시명, yfinance 심볼), ...])
_INDEX_GROUPS: list[tuple[str, list[tuple[str, str]]]] = [
    ("국내", [
        ("코스피", "^KS11"),
        ("코스닥", "^KQ11"),
        ("원/달러 환율", "USDKRW=X"),
    ]),
    ("해외 지수", [
        ("나스닥", "^IXIC"),
        ("S&P 500", "^GSPC"),
        ("다우존스", "^DJI"),
        ("나스닥100 선물", "NQ=F"),
        ("필라델피아 반도체", "^SOX"),
        ("VIX", "^VIX"),
    ]),
    ("글로벌", [
        ("니케이225", "^N225"),
        ("항셍", "^HSI"),
        ("인도 SENSEX", "^BSESN"),
        ("독일 DAX", "^GDAXI"),
        ("영국 FTSE", "^FTSE"),
        ("유로스톡스50", "^STOXX50E"),
    ]),
    ("금리/채권", [
        ("미국 10년물", "^TNX"),
        ("미국 13주", "^IRX"),
        ("국고채3년(ETF)", "114260.KS"),
        ("국고채10년(ETF)", "148070.KS"),
    ]),
    ("원자재", [
        ("금", "GC=F"),
        ("은", "SI=F"),
        ("구리", "HG=F"),
        ("WTI 원유", "CL=F"),
        ("리튬(LIT)", "LIT"),
    ]),
    ("암호화폐", [
        ("비트코인", "BTC-USD"),
        ("이더리움", "ETH-USD"),
    ]),
]


@router.get("/indices")
async def get_indices() -> dict:
    """주요 시장 지수 — 섹터별 그룹(국내/해외/원자재/암호화폐)."""
    symbols = [sym for _, members in _INDEX_GROUPS for _, sym in members]
    quotes = await fetch_quotes(symbols)
    by_sym = {q["symbol"]: q for q in quotes}

    groups: list[dict] = []
    for key, members in _INDEX_GROUPS:
        items = []
        for name, sym in members:
            q = by_sym.get(sym) or {}
            items.append({
                "name": name,
                "symbol": sym,
                "price": q.get("price"),
                "change": q.get("change"),
                "change_pct": q.get("change_pct"),
                "error": q.get("error"),
            })
        groups.append({"key": key, "items": items})
    return {"groups": groups}


# ── 시장 심리 (CNN Fear & Greed) ───────────────────────────────────────────────

_FG_URL = "https://production.dataviz.cnn.io/index/fearandgreed/graphdata"
_FG_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
# (timestamp, payload) 10분 캐시
_fg_cache: tuple[float, dict] | None = None

_FG_LABEL = {
    "extreme fear": "극도의 공포",
    "fear": "공포",
    "neutral": "중립",
    "greed": "탐욕",
    "extreme greed": "극도의 탐욕",
}


@router.get("/sentiment")
async def get_sentiment() -> dict:
    """CNN Fear & Greed 지수 (0~100). 10분 캐시. 실패 시 available=False."""
    global _fg_cache
    now = time.time()
    if _fg_cache and now - _fg_cache[0] < 600:
        return _fg_cache[1]
    try:
        timeout = aiohttp.ClientTimeout(total=12)
        async with aiohttp.ClientSession(timeout=timeout) as s:
            async with s.get(_FG_URL, headers={"User-Agent": _FG_UA}) as r:
                if r.status != 200:
                    return {"available": False}
                data = await r.json(content_type=None)
    except Exception as exc:
        logger.warning("fear_greed_failed", error=str(exc)[:150])
        return {"available": False}

    fg = data.get("fear_and_greed", {})
    score = fg.get("score")
    rating = str(fg.get("rating") or "").lower()
    if score is None:
        return {"available": False}
    result = {
        "available": True,
        "score": round(float(score), 1),
        "rating": rating,
        "label": _FG_LABEL.get(rating, rating),
        "prev_close": fg.get("previous_close"),
        "prev_week": fg.get("previous_1_week"),
        "prev_month": fg.get("previous_1_month"),
    }
    _fg_cache = (now, result)
    return result


# ── 예수금 (수동 입력, 원화/달러 구분, app_settings 저장) ──────────────────────

_CASH_KEY = "portfolio_cash_krw"   # 원화 예수금
_CASH_USD_KEY = "portfolio_cash_usd"  # 달러 예수금


async def _get_cash(storage: MissionStorage, key: str) -> float:
    raw = await storage.get_setting(key)
    try:
        return float(raw) if raw is not None else 0.0
    except ValueError:
        return 0.0


class DepositRequest(BaseModel):
    amount_krw: float | None = None
    amount_usd: float | None = None


@router.get("/deposit")
async def get_deposit() -> dict:
    storage = _require_storage()
    return {
        "amount_krw": await _get_cash(storage, _CASH_KEY),
        "amount_usd": await _get_cash(storage, _CASH_USD_KEY),
    }


@router.post("/deposit")
async def set_deposit(req: DepositRequest) -> dict:
    storage = _require_storage()
    if req.amount_krw is not None:
        await storage.set_setting(_CASH_KEY, str(max(0.0, req.amount_krw)))
    if req.amount_usd is not None:
        await storage.set_setting(_CASH_USD_KEY, str(max(0.0, req.amount_usd)))
    return {
        "ok": True,
        "amount_krw": await _get_cash(storage, _CASH_KEY),
        "amount_usd": await _get_cash(storage, _CASH_USD_KEY),
    }


async def compute_balance(storage: MissionStorage) -> dict:
    """잔고 요약 계산 — /balance와 일별 스냅샷이 공유하는 단일 경로."""
    balance: dict[str, Any] = {}
    if _kis is not None:
        balance = await _kis.get_balance()
    if balance and balance.get("eval_amount", 0) != 0:
        return {**balance, "source": "live"}

    rate = await usd_krw_rate() or 0.0
    rows = await storage.list_holdings()
    enriched = await _enrich_with_live(rows, rate)
    summary = await _balance_live(enriched)

    # 예수금: 수동 입력(원화 + 달러 환산) 우선, 둘 다 0이면 KIS 실시간 예수금
    cash_krw = await _get_cash(storage, _CASH_KEY)
    cash_usd = await _get_cash(storage, _CASH_USD_KEY)
    cash = cash_krw + (cash_usd * rate if rate else 0.0)
    if not cash:
        cash = (balance or {}).get("total_deposit") or 0.0
    summary["cash_deposit"] = round(cash, 0)
    summary["cash_krw"] = round(cash_krw, 0)
    summary["cash_usd"] = round(cash_usd, 2)
    summary["total_asset"] = round(summary["eval_amount"] + cash, 0)
    return {**summary, "source": "manual"}


@router.get("/balance")
async def get_balance() -> dict:
    """잔고 요약 — KIS 실시간 우선, 비면 수동목록 실시간 집계(원화 환산)."""
    return await compute_balance(_require_storage())


# ── 일별 자산 스냅샷 (자산 추이) ───────────────────────────────────────────────

async def take_snapshot(storage: MissionStorage, date: str | None = None) -> dict:
    """현재 balance로 오늘(또는 지정일) 스냅샷 upsert. 저장한 행 반환."""
    if date is None:
        date = datetime.now().strftime("%Y-%m-%d")
    bal = await compute_balance(storage)
    vals = {
        "total_asset": bal.get("total_asset", bal.get("eval_amount", 0)),
        "eval_amount": bal.get("eval_amount", 0),
        "purchase_amount": bal.get("purchase_amount", 0),
        "eval_pnl": bal.get("eval_pnl", 0),
        "realized_pnl": 0,  # 매매손익 — lot 추적 없어 0 (trades 연동 시 확장)
        "pnl_rate": bal.get("pnl_rate", 0),
        "cash_deposit": bal.get("cash_deposit", 0),
        "usd_krw": bal.get("usd_krw", 0),
    }
    await storage.upsert_asset_snapshot(date, vals)
    return {"date": date, **vals}


@router.post("/snapshot")
async def create_snapshot() -> dict:
    """지금 시점으로 오늘 스냅샷 1건 생성/갱신 (수동 — 첫 데이터 시드용)."""
    return await take_snapshot(_require_storage())


@router.get("/snapshots")
async def get_snapshots(
    start: str = Query(default=""),
    end: str = Query(default=""),
) -> dict:
    """기간 내 일별 자산 스냅샷 (날짜 오름차순)."""
    rows = await _require_storage().list_asset_snapshots(start=start, end=end)
    return {"items": rows}


@router.get("/trades")
async def get_trades(
    start_date: str = Query(default=""),
    end_date: str = Query(default=""),
) -> dict:
    """거래내역 — KIS 실시간 체결 + DB 저장 내역 병합 (중복 제거)."""
    storage = _require_storage()
    live: list[dict[str, Any]] = []
    if _kis is not None:
        live = await _kis.get_trades(start_date=start_date, end_date=end_date)
    db = await _db_trades(storage)

    seen: set[tuple[str, str]] = set()
    merged: list[dict[str, Any]] = []
    for trade in live + db:
        key = (str(trade.get("symbol", "")), str(trade.get("traded_at", "")))
        if key not in seen:
            seen.add(key)
            merged.append(trade)
    return {"items": merged, "total": len(merged)}


# ── 보유종목 CRUD (수동 관리) ──────────────────────────────────────────────────


class HoldingCreate(BaseModel):
    symbol: str
    name: str | None = None
    market: str | None = None        # KR / US (미지정 시 심볼로 추론)
    quantity: float
    avg_price: float                 # 종목 통화 기준 (KR=원, US=USD)


class HoldingUpdate(BaseModel):
    symbol: str | None = None
    name: str | None = None
    market: str | None = None
    quantity: float | None = None
    avg_price: float | None = None


def _infer_market(symbol: str) -> str:
    return "KR" if symbol.endswith((".KS", ".KQ")) else "US"


@router.post("/holdings")
async def add_holding(req: HoldingCreate) -> dict:
    storage = _require_storage()
    symbol = normalize_symbol(req.symbol)
    # 시세 조회로 종목 검증 + 이름/시장 자동 채움
    found = await fetch_quotes([symbol])
    q = found[0] if found and not found[0].get("error") else None
    if q:
        symbol = q["symbol"]
    market = req.market or (q.get("market") if q else None) or _infer_market(symbol)
    name = (req.name or (q.get("name") if q else None) or symbol)[:40]
    hid = await storage.add_holding(symbol, name, market, req.quantity, req.avg_price)
    return {"id": hid, "symbol": symbol, "name": name, "market": market}


@router.patch("/holdings/{holding_id}")
async def update_holding(holding_id: int, req: HoldingUpdate) -> dict:
    storage = _require_storage()
    fields = req.model_dump(exclude_unset=True)
    if "symbol" in fields and fields["symbol"]:
        fields["symbol"] = normalize_symbol(fields["symbol"])
        fields.setdefault("market", _infer_market(fields["symbol"]))
    await storage.update_holding(holding_id, fields)
    return {"ok": True, "id": holding_id}


@router.delete("/holdings/{holding_id}")
async def delete_holding(holding_id: int) -> dict:
    await _require_storage().delete_holding(holding_id)
    return {"deleted": holding_id}


__all__ = ["router", "init"]
