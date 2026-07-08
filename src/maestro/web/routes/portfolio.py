"""포트폴리오 엔드포인트 (/api/portfolio) — 보유종목 / 잔고 / 거래내역.

KIS OpenAPI가 보유종목을 응답하면 실시간 데이터를, 비어 있으면 DB의 수동
보유 목록(holdings_snapshot)을 사용하되 **현재가는 yfinance 실시간으로 갱신**한다.
보유종목은 사용자가 추가/수정/삭제할 수 있다(수량·평단가·종목정보).
"""

from __future__ import annotations

import asyncio
import math
import time
from datetime import datetime
from typing import Any

import aiohttp
import structlog
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from ...core.broker import BrokerClient
from ...core.quotes import clear_cache, fetch_history, fetch_indices, fetch_quotes, normalize_symbol, usd_krw_rate
from ...core.tickers import kr_name, resolve_kr
from ...core.storage import MissionStorage

logger = structlog.get_logger()

router = APIRouter(prefix="/api/portfolio", tags=["portfolio"])


def _calc_fx(market: str | None, rate: float) -> float:
    """원화 환산 배율 — US는 환율(없으면 0), 그 외(국내)는 1.0."""
    if market == "US":
        return rate if rate else 0.0
    return 1.0


# USD/KRW 환율 — 조회 실패 시 마지막 성공값, 그것도 없으면 폴백 상수.
# rate=0으로 US 종목·당일손익이 0으로 조용히 손상되는 것을 방지한다.
_RATE_FALLBACK = 1300.0
_last_good_rate: float = 0.0


# 한 프런트 폴링 tick(보유/잔고/자산이 거의 동시 요청)에서 _current_holdings·
# compute_balance가 2~3회 중복 계산되던 것을 합치는 초단기 결과 캐시.
# 시세 자체는 quotes.py가 6초 캐시하므로, 여기선 DB 읽기+환산 파이썬 작업만 절약.
# 스냅샷 저장(use_cache=False)은 항상 신선값을 쓰고, refresh 버튼은 캐시를 비운다.
_COMPUTE_TTL_SEC = 4.0
_hold_cache: dict[str, Any] = {"ts": 0.0, "val": None}
_bal_cache: dict[str, Any] = {"ts": 0.0, "val": None}
# 같은 tick에 /holdings·/balance가 동시 도착할 때 계산을 1회로 합치는 single-flight 락
_hold_lock = asyncio.Lock()

# 공유 HTTP 세션 — 검색 자동완성(키 입력마다 호출)의 TLS 핸드셰이크 반복 제거.
# aiohttp 세션은 이벤트 루프에 바인딩되므로 요청 핸들러 안에서 지연 생성한다.
_http: aiohttp.ClientSession | None = None


def _get_http() -> aiohttp.ClientSession:
    global _http
    if _http is None or _http.closed:
        # 기본 timeout을 두지 않고 호출부가 요청별 timeout을 명시한다 (기존 8/12초 차등 유지)
        _http = aiohttp.ClientSession()
    return _http


async def close_http_session() -> None:
    """lifespan 종료 시 세션 정리."""
    if _http and not _http.closed:
        await _http.close()


def _invalidate_compute_cache() -> None:
    _hold_cache["val"] = None
    _bal_cache["val"] = None


async def _rate() -> float:
    global _last_good_rate
    r = await usd_krw_rate() or 0.0
    if r > 0:
        _last_good_rate = r
        return r
    if _last_good_rate > 0:
        logger.warning("usd_krw_rate_stale_fallback", using=_last_good_rate)
        return _last_good_rate
    logger.warning("usd_krw_rate_unavailable_fallback", using=_RATE_FALLBACK)
    return _RATE_FALLBACK


def _add_krw_fields(items: list[dict[str, Any]], rate: float) -> list[dict[str, Any]]:
    """KIS live 보유종목에 원화 환산 필드 보강 (manual enrich와 동일 계약).
    KIS는 일별 등락을 안 주므로 day_* 는 None — 프런트는 '—'로 표시."""
    for it in items:
        fx = _calc_fx(it.get("market"), rate)
        it["eval_amount_krw"] = round(float(it.get("eval_amount") or 0) * fx, 0)
        it["eval_pnl_krw"] = round(float(it.get("eval_pnl") or 0) * fx, 0)
        it.setdefault("day_change", None)
        it.setdefault("day_change_pct", None)
        it.setdefault("day_pnl_krw", None)
    return items

_storage: MissionStorage | None = None
_kis: BrokerClient | None = None  # 토스 우선 + KIS 폴백 아그리게이터(과거 변수명 유지)


def init(storage: MissionStorage, kis: BrokerClient) -> None:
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
        # 원화 환산 — 평가액은 현재환율, 매입원가는 '매입환율'로 환산해 환차손익까지 반영.
        # purchase_fx==0(미설정)이면 현재환율로 폴백(기존 동작 동일).
        cur_fx = _calc_fx(item.get("market"), rate)
        pfx_raw = float(item.get("purchase_fx") or 0)
        pfx = pfx_raw if (item.get("market") == "US" and pfx_raw > 0) else cur_fx
        cur_price = float(item.get("current_price") or 0)
        eval_krw = cur_price * qty * cur_fx
        cost_krw = avg * qty * pfx
        item["eval_amount_krw"] = round(eval_krw, 0)
        item["eval_pnl_krw"] = round(eval_krw - cost_krw, 0)
        item["purchase_amount_krw"] = round(cost_krw, 0)
        fx = cur_fx  # 당일손익은 현재환율 기준
        # 당일 등락(현지통화/주) + 원화 환산 당일손익
        ok = bool(q) and not (q or {}).get("error")
        chg = float((q or {}).get("change") or 0) if ok else 0.0
        item["day_change"] = round(chg, 4) if ok else None
        item["day_change_pct"] = round(float((q or {}).get("change_pct") or 0), 2) if ok else None
        # fx==0(환율 미확보 US)면 원화 당일손익 계산 불가 → None (0 오표시 방지)
        item["day_pnl_krw"] = round(chg * qty * fx, 0) if (ok and fx > 0) else None
        out.append(item)
    return out


async def _balance_live(holdings: list[dict[str, Any]]) -> dict[str, Any]:
    """보유종목(실시간 보강)으로 잔고 요약 집계 — US는 USD/KRW로 원화 환산."""
    rate = await _rate()
    eval_krw = 0.0
    purchase_krw = 0.0
    for h in holdings:
        qty = float(h.get("quantity") or 0)
        avg = float(h.get("avg_price") or 0)
        cur = float(h.get("current_price") or 0)
        cur_fx = _calc_fx(h.get("market"), rate)
        # 매입원가는 매입환율로 환산(환차손익 반영). 미설정(0)이면 현재환율 폴백.
        pfx_raw = float(h.get("purchase_fx") or 0)
        pfx = pfx_raw if (h.get("market") == "US" and pfx_raw > 0) else cur_fx
        eval_krw += cur * qty * cur_fx
        purchase_krw += avg * qty * pfx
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
    # 다른 storage 메서드는 _check_conn()으로 RuntimeError를 던지지만, 거래내역은
    # KIS 실시간과 병합되는 보조 데이터라 강등(빈 목록)으로 처리. 단, 조용한 실패를
    # 막기 위해 미연결을 경고 로깅한다(관찰성).
    if not storage._conn:
        logger.warning("db_trades_no_conn")
        return []
    async with storage._conn.execute(
        "SELECT symbol, name, market, side, quantity, price, amount, traded_at, memo"
        " FROM trades ORDER BY traded_at DESC LIMIT 100"
    ) as cur:
        cols = [d[0] for d in cur.description]
        return [dict(zip(cols, row)) for row in await cur.fetchall()]


# ── 조회 엔드포인트 ────────────────────────────────────────────────────────────


def _apply_display_names(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """표시 통일 — 국장(KR)은 한글 회사명(알려진 경우), 미장(US)은 티커.

    프런트는 KR=name, US=ticker로 표시하므로 KR name에 한글명을 채워준다(기존 보유종목 포함).
    """
    for it in items:
        if it.get("market") == "KR":
            kn = kr_name(str(it.get("symbol") or ""))
            if kn:
                it["name"] = kn
    return items


async def _current_holdings(
    storage: MissionStorage, use_cache: bool = True
) -> tuple[list[dict[str, Any]], str, float]:
    """현재 보유종목(원화 환산 포함). KIS 실시간 우선, 비면 DB+yfinance. (items, source, usd_krw)."""
    if use_cache and _hold_cache["val"] is not None and time.monotonic() - _hold_cache["ts"] < _COMPUTE_TTL_SEC:
        return _hold_cache["val"]
    async with _hold_lock:
        # double-check — 락 대기 중 선행 요청이 계산을 끝냈으면 그 결과 재사용
        if use_cache and _hold_cache["val"] is not None and time.monotonic() - _hold_cache["ts"] < _COMPUTE_TTL_SEC:
            return _hold_cache["val"]
        rate = await _rate()
        if _kis is not None:
            items = await _kis.get_holdings()
            if items:
                result = (_apply_display_names(_add_krw_fields(items, rate)), "live", rate)
                _hold_cache["val"], _hold_cache["ts"] = result, time.monotonic()
                return result
        rows = await storage.list_holdings()
        enriched = await _enrich_with_live(rows, rate)
        result = (_apply_display_names(enriched), "manual", rate)
        _hold_cache["val"], _hold_cache["ts"] = result, time.monotonic()
        return result


@router.get("/holdings")
async def get_holdings(refresh: bool = Query(default=False)) -> dict:
    """보유종목 — KIS 실시간 우선, 비면 DB 수동목록 + yfinance 실시간 현재가.

    refresh=1이면 시세 캐시를 비우고 강제 재조회 — 수동 '새로고침' 버튼용.
    """
    if refresh:
        clear_cache()
        _invalidate_compute_cache()
    items, source, rate = await _current_holdings(_require_storage(), use_cache=not refresh)
    return {"items": items, "source": source, "usd_krw": rate}


# 시장 지수 — 섹터(그룹)별. (그룹키, 라벨, [(표시명, yfinance 심볼), ...])
# 증권 대시보드 지수 — 국내 / 미국 / 글로벌 / 기타(선물·원자재·환율·금리·코인)
_INDEX_GROUPS: list[tuple[str, list[tuple[str, str]]]] = [
    ("국내", [
        ("코스피", "^KS11"),
        ("코스닥", "^KQ11"),
        ("코스피200", "^KS200"),
        ("원/달러 환율", "USDKRW=X"),
    ]),
    ("미국", [
        ("다우존스", "^DJI"),
        ("나스닥 종합", "^IXIC"),
        ("S&P 500", "^GSPC"),
        ("나스닥100", "^NDX"),
        ("러셀2000", "^RUT"),
        ("필라델피아 반도체", "^SOX"),
        ("VIX", "^VIX"),
    ]),
    ("글로벌", [
        ("니케이225", "^N225"),
        ("항셍", "^HSI"),
        ("상해종합", "000001.SS"),
        ("유로스톡스50", "^STOXX50E"),
        ("독일 DAX", "^GDAXI"),
        ("영국 FTSE", "^FTSE"),
        ("인도 SENSEX", "^BSESN"),
        ("브라질 BOVESPA", "^BVSP"),
    ]),
    ("기타", [
        ("S&P500 선물", "ES=F"),
        ("나스닥100 선물", "NQ=F"),
        ("다우 선물", "YM=F"),
        ("달러인덱스", "DX-Y.NYB"),
        ("미국 10년물", "^TNX"),
        ("국제 금", "GC=F"),
        ("WTI 원유", "CL=F"),
        ("구리", "HG=F"),
        ("비트코인", "BTC-USD"),
        ("이더리움", "ETH-USD"),
    ]),
]


@router.get("/history")
async def get_price_history(
    symbol: str = Query(..., description="yfinance 심볼 또는 6자리 코드"),
    range: str = Query("1mo", description="1d|5d|1mo|3mo|6mo"),
) -> dict:
    """간이 라인 차트용 종가 시계열 — 타일/보유종목 마우스오버 차트가 호출. 10분 캐시."""
    return await fetch_history(normalize_symbol(symbol), range)


@router.get("/indices")
async def get_indices() -> dict:
    """주요 시장 지수 — 섹터별 그룹(국내/해외/원자재/금리). 일봉 배치(.info 없이)로 빠르게."""
    symbols = [sym for _, members in _INDEX_GROUPS for _, sym in members]
    data = await fetch_indices(symbols)
    _empty = {"price": None, "change": None, "change_pct": None, "error": "조회 실패"}

    groups: list[dict] = []
    for key, members in _INDEX_GROUPS:
        items = [{"name": name, "symbol": sym, **(data.get(sym) or _empty)} for name, sym in members]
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

# CNN F&G 7개 구성요소 (응답 키 → 한국어 라벨) — 이미 받는 데이터라 추가 호출 없음
_FG_COMPONENTS = [
    ("market_momentum_sp500", "시장 모멘텀"),
    ("stock_price_strength", "주가 강도"),
    ("stock_price_breadth", "주가 폭"),
    ("put_call_options", "풋/콜 옵션"),
    ("market_volatility_vix", "변동성(VIX)"),
    ("junk_bond_demand", "정크본드 수요"),
    ("safe_haven_demand", "안전자산 수요"),
]


@router.get("/sentiment")
async def get_sentiment() -> dict:
    """CNN Fear & Greed 지수 (0~100). 10분 캐시. 실패 시 available=False."""
    global _fg_cache
    now = time.time()
    if _fg_cache and now - _fg_cache[0] < 600:
        return _fg_cache[1]
    try:
        s = _get_http()
        async with s.get(_FG_URL, headers={"User-Agent": _FG_UA},
                         timeout=aiohttp.ClientTimeout(total=12)) as r:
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
    components = []
    for key, label in _FG_COMPONENTS:
        c = data.get(key)
        if isinstance(c, dict) and c.get("score") is not None:
            crating = str(c.get("rating") or "").lower()
            components.append({
                "label": label,
                "score": round(float(c["score"]), 1),
                "rating": crating,
                "rating_ko": _FG_LABEL.get(crating, crating),
            })

    result = {
        "available": True,
        "score": round(float(score), 1),
        "rating": rating,
        "label": _FG_LABEL.get(rating, rating),
        "prev_close": fg.get("previous_close"),
        "prev_week": fg.get("previous_1_week"),
        "prev_month": fg.get("previous_1_month"),
        "prev_year": fg.get("previous_1_year"),
        "components": components,
    }
    _fg_cache = (now, result)
    return result


# ── 암호화폐 공포·탐욕 지수 (alternative.me, 무료/키 불필요) ──────────────────────
_CRYPTO_FG_URL = "https://api.alternative.me/fng/?limit=1"
_crypto_fg_cache: tuple[float, dict] | None = None
_CRYPTO_FG_LABEL = {
    "extreme fear": "극도의 공포",
    "fear": "공포",
    "neutral": "중립",
    "greed": "탐욕",
    "extreme greed": "극도의 탐욕",
}


@router.get("/crypto-sentiment")
async def get_crypto_sentiment() -> dict:
    """암호화폐 공포·탐욕 지수 (0~100). 10분 캐시. 실패 시 available=False."""
    global _crypto_fg_cache
    now = time.time()
    if _crypto_fg_cache and now - _crypto_fg_cache[0] < 600:
        return _crypto_fg_cache[1]
    try:
        s = _get_http()
        async with s.get(_CRYPTO_FG_URL, timeout=aiohttp.ClientTimeout(total=12)) as r:
            if r.status != 200:
                return {"available": False}
            data = await r.json(content_type=None)
    except Exception as exc:
        logger.warning("crypto_fear_greed_failed", error=str(exc)[:150])
        return {"available": False}

    arr = data.get("data") or []
    if not arr:
        return {"available": False}
    item = arr[0]
    try:
        score = float(item.get("value"))
    except (TypeError, ValueError):
        return {"available": False}
    cls = str(item.get("value_classification") or "").lower()
    result = {
        "available": True,
        "score": round(score, 1),
        "rating": cls,
        "label": _CRYPTO_FG_LABEL.get(cls, cls),
    }
    _crypto_fg_cache = (now, result)
    return result


# ── 야간 예상가 (전일 종가 × 야간 미국 지수선물 변동률) ─────────────────────────
# yfinance엔 코스피200 야간선물·개별종목 야간 시세가 없다. 대신 24시간 거래되는
# 미국 지수선물(NQ=F 나스닥100, ES=F S&P500)의 변동률을 전일 종가에 반영해
# "예상가"를 추정한다. 실거래가 아닌 추정치 — 산출식은 프런트 툴팁에 명시.
# (표시명, 종목코드, 선물 basis 라벨, [선물 심볼들 — 여럿이면 변동률 평균])
_NIGHT_TILES: list[tuple[str, str, str, list[str]]] = [
    ("삼성전자", "005930.KS", "나스닥100 선물", ["NQ=F"]),
    ("SK하이닉스", "000660.KS", "나스닥100 선물", ["NQ=F"]),
    ("현대차", "005380.KS", "S&P500 선물", ["ES=F"]),
    ("코스피(예상)", "^KS11", "나스닥100·S&P500 선물 평균", ["NQ=F", "ES=F"]),
]
# 야간 글로벌 선물 — 24시간 거래되어 예상가의 근거가 되는 실제 선물 시세 (표시명, 심볼)
_NIGHT_FUTURES: list[tuple[str, str]] = [
    ("나스닥100 선물", "NQ=F"),
    ("S&P500 선물", "ES=F"),
    ("다우 선물", "YM=F"),
]
_night_cache: tuple[float, dict] | None = None


@router.get("/night-estimate")
async def get_night_estimate() -> dict:
    """야간 예상가 — 전일 종가 × (1 + 야간 미국 지수선물 변동률). 60초 캐시.

    추정치이며 실거래가가 아니다. 개별 한국 종목·코스피는 야간 직접 거래/선물
    시세가 yfinance에 없어, 24시간 거래되는 미국 지수선물 변동률로 근사한다.
    """
    global _night_cache
    now = time.time()
    if _night_cache and now - _night_cache[0] < 60:
        return _night_cache[1]

    stock_syms = [code for _, code, _, _ in _NIGHT_TILES]
    fut_syms = [sym for _, sym in _NIGHT_FUTURES]  # NQ=F, ES=F (예상가 산출) + YM=F (표시)
    quotes = await fetch_quotes(stock_syms + fut_syms)
    by = {q["symbol"]: q for q in quotes}
    fut_pct = {s: by.get(s, {}).get("change_pct") for s in fut_syms}

    # 실제 야간 선물 시세 (예상가의 근거) — 가격·변동률 그대로 노출
    futures = []
    for fname, fsym in _NIGHT_FUTURES:
        fq = by.get(fsym, {})
        futures.append({
            "name": fname,
            "symbol": fsym,
            "price": fq.get("price"),
            "change": fq.get("change"),
            "change_pct": fq.get("change_pct"),
            "error": fq.get("error"),
        })

    tiles: list[dict] = []
    for name, code, basis_label, fut_list in _NIGHT_TILES:
        q = by.get(code, {})
        # 야간엔 KRX 휴장이라 price=직전 정규장 종가 → 예상가의 기준값으로 정확하다.
        prev = q.get("price")
        # NaN/비수치 방어 — yfinance가 거래 부재 등으로 NaN을 줄 수 있고, round(NaN)은 ValueError.
        pcts = [fut_pct[s] for s in fut_list
                if isinstance(fut_pct.get(s), (int, float)) and math.isfinite(fut_pct[s])]
        fpct = (sum(pcts) / len(pcts)) if pcts else None
        valid = isinstance(prev, (int, float)) and math.isfinite(prev) and fpct is not None
        if valid:
            raw = prev * (1 + fpct / 100)
            expected = round(raw) if code.endswith(".KS") else round(raw, 2)
        else:
            expected = None
            logger.warning("night_estimate_incomplete", code=code,
                           has_prev=prev is not None, has_futures=fpct is not None,
                           error=q.get("error"))
        tiles.append({
            "name": name,
            "code": code,
            "prev_close": prev,
            "futures_basis": basis_label,
            "futures_syms": fut_list,
            "futures_pct": round(fpct, 2) if fpct is not None else None,
            "expected_price": expected,
            "expected_pct": round(fpct, 2) if fpct is not None else None,
            "error": q.get("error") or (None if valid else "데이터 부족"),
        })

    result = {
        "tiles": tiles,
        "futures": futures,
        "note": "전일 종가 × (1 + 야간 미국 지수선물 변동률) 추정치 — 실거래가 아님",
    }
    _night_cache = (now, result)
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
    _invalidate_compute_cache()  # 예수금 변경 즉시 잔고 반영
    return {
        "ok": True,
        "amount_krw": await _get_cash(storage, _CASH_KEY),
        "amount_usd": await _get_cash(storage, _CASH_USD_KEY),
    }


async def compute_balance(storage: MissionStorage, use_cache: bool = True) -> dict:
    """잔고 요약 계산 — /balance와 일별 스냅샷이 공유하는 단일 경로."""
    now = time.monotonic()
    if use_cache and _bal_cache["val"] is not None and now - _bal_cache["ts"] < _COMPUTE_TTL_SEC:
        return _bal_cache["val"]
    rate = await _rate()
    balance: dict[str, Any] = {}
    if _kis is not None:
        balance = await _kis.get_balance()
    if balance and balance.get("eval_amount", 0) != 0:
        result = {**balance, "usd_krw": rate, "source": "live"}
        _bal_cache["val"], _bal_cache["ts"] = result, now
        return result

    # _current_holdings와 계산 경로 공유 — 같은 tick의 /holdings·/balance가
    # DB 읽기 + 시세 매칭 + 원화 환산을 두 번 돌지 않게 한다 (single-flight 포함)
    enriched, _, rate = await _current_holdings(storage, use_cache=use_cache)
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
    result = {**summary, "source": "manual"}
    _bal_cache["val"], _bal_cache["ts"] = result, now
    return result


@router.get("/balance")
async def get_balance() -> dict:
    """잔고 요약 — KIS 실시간 우선, 비면 수동목록 실시간 집계(원화 환산)."""
    return await compute_balance(_require_storage())


# ── 일별 자산 스냅샷 (자산 추이) ───────────────────────────────────────────────

async def take_snapshot(storage: MissionStorage, date: str | None = None) -> dict:
    """현재 balance로 오늘(또는 지정일) 스냅샷 upsert. 저장한 행 반환."""
    if date is None:
        date = datetime.now().strftime("%Y-%m-%d")
    bal = await compute_balance(storage, use_cache=False)  # 저장값은 항상 신선하게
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
    # 종목별 스냅샷도 동일 날짜로 교체 저장 (quotes 캐시로 추가 호출 부담 최소)
    holding_count = 0
    try:
        holdings, _, _ = await _current_holdings(storage, use_cache=False)
        hold_rows = [{
            "symbol": h.get("symbol"), "name": h.get("name"), "market": h.get("market"),
            "quantity": h.get("quantity"), "avg_price": h.get("avg_price"),
            "current_price": h.get("current_price"),
            "eval_amount_krw": h.get("eval_amount_krw"),
            "eval_pnl_krw": h.get("eval_pnl_krw"), "pnl_rate": h.get("pnl_rate"),
        } for h in holdings if h.get("symbol")]
        holding_count = await storage.replace_holding_snapshots(date, hold_rows)
    except Exception as exc:
        logger.warning("holding_snapshot_failed", date=date, error=str(exc)[:150])
    return {"date": date, "holding_count": holding_count, **vals}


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


class SnapshotUpdate(BaseModel):
    total_asset: float | None = None
    eval_amount: float | None = None
    purchase_amount: float | None = None
    eval_pnl: float | None = None
    realized_pnl: float | None = None
    pnl_rate: float | None = None
    cash_deposit: float | None = None
    usd_krw: float | None = None


@router.patch("/snapshots/{date}")
async def update_snapshot(date: str, req: SnapshotUpdate) -> dict:
    """잘못 들어간 일별 스냅샷 수기 보정 (date=YYYY-MM-DD)."""
    n = await _require_storage().update_asset_snapshot(date, req.model_dump(exclude_unset=True))
    if n == 0:
        raise HTTPException(status_code=404, detail="해당 날짜 스냅샷 없음")
    return {"ok": True, "date": date}


@router.delete("/snapshots/{date}")
async def delete_snapshot(date: str) -> dict:
    """잘못 들어간 일별 스냅샷 삭제 (date=YYYY-MM-DD)."""
    n = await _require_storage().delete_asset_snapshot(date)
    if n == 0:
        raise HTTPException(status_code=404, detail="해당 날짜 스냅샷 없음")
    return {"deleted": n, "date": date}


# ── 보유종목 일별 스냅샷 (종목별 추이) ─────────────────────────────────────────

@router.get("/holding-snapshots")
async def get_holding_snapshots(
    start: str = Query(default=""),
    end: str = Query(default=""),
    symbol: str = Query(default=""),
) -> dict:
    """기간 내 보유종목 일별 스냅샷 (날짜·종목 오름차순)."""
    rows = await _require_storage().list_holding_snapshots(start=start, end=end, symbol=symbol)
    return {"items": rows}


class HoldingSnapshotUpdate(BaseModel):
    quantity: float | None = None
    avg_price: float | None = None
    current_price: float | None = None
    eval_amount_krw: float | None = None
    eval_pnl_krw: float | None = None
    pnl_rate: float | None = None


@router.patch("/holding-snapshots/{date}")
async def update_holding_snapshot_route(
    date: str, req: HoldingSnapshotUpdate, symbol: str = Query(...),
) -> dict:
    """보유종목 스냅샷 1건 수기 보정 (date + symbol)."""
    n = await _require_storage().update_holding_snapshot(
        date, symbol, req.model_dump(exclude_unset=True))
    if n == 0:
        raise HTTPException(status_code=404, detail="해당 스냅샷 없음")
    return {"ok": True, "date": date, "symbol": symbol}


@router.delete("/holding-snapshots/{date}")
async def delete_holding_snapshots_route(date: str, symbol: str = Query(default="")) -> dict:
    """보유종목 스냅샷 삭제 — symbol 지정 시 1건, 미지정 시 해당 날짜 전체."""
    n = await _require_storage().delete_holding_snapshot(date, symbol)
    if n == 0:
        raise HTTPException(status_code=404, detail="해당 스냅샷 없음")
    return {"deleted": n, "date": date, "symbol": symbol or None}


# ── 스냅샷 자동 기록 설정 (증권 기말·보유종목 + 자산 순자산 스냅샷, ADMIN에서 관리) ────
# snapshot_time      : HH:MM — 이 시각 이후 첫 틱에 기록
# snapshot_every_days: 주기(일). 1=매일, 7=매주, 0=자동 기록 끔. 마지막 스냅샷 이후 N일 경과 시 발화.
SNAPSHOT_TIME_KEY = "snapshot_time"
SNAPSHOT_EVERY_KEY = "snapshot_every_days"
DEFAULT_SNAPSHOT_TIME = "00:00"
DEFAULT_SNAPSHOT_EVERY = 1
MAX_SNAPSHOT_EVERY = 365


def _valid_hhmm(t: str) -> bool:
    parts = t.split(":")
    return (len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit()
            and 0 <= int(parts[0]) <= 23 and 0 <= int(parts[1]) <= 59)


async def _read_every_days(storage: MissionStorage) -> int:
    """저장된 스냅샷 주기(일). 미설정/오류 시 기본 1(매일)."""
    raw = await storage.get_setting(SNAPSHOT_EVERY_KEY)
    try:
        return max(0, min(MAX_SNAPSHOT_EVERY, int(raw))) if raw is not None else DEFAULT_SNAPSHOT_EVERY
    except (ValueError, TypeError):
        return DEFAULT_SNAPSHOT_EVERY


@router.get("/snapshot-config")
async def get_snapshot_config() -> dict:
    """자동 스냅샷 시각(HH:MM) + 주기(일). 증권·자산 스냅샷 모두 이 설정으로 자동 기록."""
    storage = _require_storage()
    raw = await storage.get_setting(SNAPSHOT_TIME_KEY)
    return {"snapshot_time": raw or DEFAULT_SNAPSHOT_TIME,
            "snapshot_every_days": await _read_every_days(storage)}


class SnapshotConfig(BaseModel):
    snapshot_time: str
    snapshot_every_days: int | None = None


@router.put("/snapshot-config")
async def set_snapshot_config(req: SnapshotConfig) -> dict:
    storage = _require_storage()
    t = req.snapshot_time.strip()
    if not _valid_hhmm(t):
        raise HTTPException(status_code=400, detail="시각은 HH:MM(00:00~23:59) 형식이어야 합니다")
    await storage.set_setting(SNAPSHOT_TIME_KEY, t)
    every = DEFAULT_SNAPSHOT_EVERY
    if req.snapshot_every_days is not None:
        every = req.snapshot_every_days
        if not (0 <= every <= MAX_SNAPSHOT_EVERY):
            raise HTTPException(status_code=400, detail=f"주기는 0~{MAX_SNAPSHOT_EVERY}일 (0=끔)")
        await storage.set_setting(SNAPSHOT_EVERY_KEY, str(every))
    return {"ok": True, "snapshot_time": t, "snapshot_every_days": every}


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
    purchase_fx: float = 0           # 매입 시점 USD/KRW (US 전용, 0=현재환율 폴백)


class HoldingUpdate(BaseModel):
    symbol: str | None = None
    name: str | None = None
    market: str | None = None
    quantity: float | None = None
    avg_price: float | None = None
    purchase_fx: float | None = None


def _infer_market(symbol: str) -> str:
    return "KR" if symbol.endswith((".KS", ".KQ")) else "US"


@router.post("/holdings")
async def add_holding(req: HoldingCreate) -> dict:
    storage = _require_storage()
    # 국내 종목은 한글명/별칭/코드 모두 허용 → 코드(.KS)로 정규화 + 한글명 확보
    code, kname = resolve_kr(req.symbol)
    symbol = f"{code}.KS" if code else normalize_symbol(req.symbol)
    # 시세 조회로 종목 검증 + 이름/시장 자동 채움
    found = await fetch_quotes([symbol])
    q = found[0] if found and not found[0].get("error") else None
    if q:
        symbol = q["symbol"]
    market = req.market or (q.get("market") if q else None) or _infer_market(symbol)
    if market == "KR":
        # 국장: 한글 회사명 우선(입력명 > 매핑 > 코드매핑 > 시세명 > 코드)
        name = (req.name or kname or kr_name(symbol) or (q.get("name") if q else None) or symbol)[:40]
    else:
        # 미장: 티커 위주(입력명 > 시세명 > 심볼)
        name = (req.name or (q.get("name") if q else None) or symbol)[:40]
    hid = await storage.add_holding(symbol, name, market, req.quantity, req.avg_price, req.purchase_fx)
    _invalidate_compute_cache()  # 추가 즉시 반영(4초 지연 방지)
    return {"id": hid, "symbol": symbol, "name": name, "market": market}


@router.patch("/holdings/{holding_id}")
async def update_holding(holding_id: int, req: HoldingUpdate) -> dict:
    storage = _require_storage()
    fields = req.model_dump(exclude_unset=True)
    if "symbol" in fields and fields["symbol"]:
        fields["symbol"] = normalize_symbol(fields["symbol"])
        fields.setdefault("market", _infer_market(fields["symbol"]))
    await storage.update_holding(holding_id, fields)
    _invalidate_compute_cache()
    return {"ok": True, "id": holding_id}


@router.delete("/holdings/{holding_id}")
async def delete_holding(holding_id: int) -> dict:
    await _require_storage().delete_holding(holding_id)
    _invalidate_compute_cache()
    return {"deleted": holding_id}


# ── 종목 검색 (추가 팝업용) ──────────────────────────────────────────────────────
# 로컬 KR 매핑(주요 종목 즉시) + Yahoo Finance 검색(미국·해외 + 그 외 KR)을 병합한다.
_YH_SEARCH_URL = "https://query2.finance.yahoo.com/v1/finance/search"
_YH_HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) MAESTRO/1.0"}

# 네이버 금융 종목 자동완성 — 국내 상장(주식·ETF·ETN)을 한글명으로 검색. Yahoo가 못 잡는
# 단일종목 레버리지/인버스 ETF·ETN까지 코드와 함께 반환한다.
_NAVER_AC_URL = "https://ac.stock.naver.com/ac"
_NAVER_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) MAESTRO/1.0",
    "Referer": "https://finance.naver.com/",
}
# ETF/ETN 성격 표기용 키워드 (UI 미사용이지만 데이터 정합성 위해 type 추정).
_ETP_HINTS = ("ETF", "ETN", "레버리지", "인버스", "선물", "단일종목")
# 네이버 typeCode → yfinance 접미사. 여기 없는 시장(KONEX 등)은 /quote가 해석 불가하므로
# 검색 결과에 노출하지 않는다(국내 ETF/ETN은 KOSPI/KOSDAQ로 분류돼 그대로 포함됨).
_NAVER_SUFFIX = {"KOSPI": ".KS", "KOSDAQ": ".KQ"}


def _kr_local_matches(q: str, limit: int) -> list[dict]:
    """로컬 KR 매핑(KR_NAMES/KR_ALIASES)에서 q 부분일치 종목 후보."""
    from ...core.tickers import KR_ALIASES, KR_NAMES

    ql = q.strip().lower()
    if not ql:
        return []
    out: list[dict] = []
    seen: set[str] = set()
    for code, name in KR_NAMES.items():
        if ql in name.lower() or ql in code:
            out.append({"symbol": f"{code}.KS", "name": name, "market": "KR", "exchange": "KRX", "type": "EQUITY"})
            seen.add(code)
    for alias, code in KR_ALIASES.items():
        if code not in seen and ql in alias:
            out.append({"symbol": f"{code}.KS", "name": KR_NAMES.get(code, code), "market": "KR", "exchange": "KRX", "type": "EQUITY"})
            seen.add(code)
    return out[:limit]


async def _yahoo_search(q: str, limit: int) -> list[dict]:
    """Yahoo Finance 검색 — 미국/해외 + 한국 종목 후보 (EQUITY/ETF만)."""
    params = {"q": q, "quotesCount": str(limit), "newsCount": "0", "listsCount": "0"}
    try:
        session = _get_http()
        async with session.get(_YH_SEARCH_URL, params=params, headers=_YH_HEADERS,
                               timeout=aiohttp.ClientTimeout(total=8)) as resp:
            if resp.status != 200:
                return []
            data = await resp.json()
    except Exception as exc:
        logger.warning("stock_search_failed", error=str(exc)[:120])
        return []
    out: list[dict] = []
    for it in data.get("quotes", []):
        qt = it.get("quoteType")
        sym = str(it.get("symbol") or "")
        if qt not in ("EQUITY", "ETF") or not sym:
            continue
        market = "KR" if sym.upper().endswith((".KS", ".KQ")) else "US"
        # 보유종목은 KR/US만 지원 — 해외 교차상장(AAPL.VI/.SA/.SW 등 점 포함 비-KR)은 제외
        if market == "US" and "." in sym:
            continue
        name = (kr_name(sym) if market == "KR" else "") or it.get("shortname") or it.get("longname") or sym
        out.append({
            "symbol": sym, "name": name, "market": market,
            "exchange": it.get("exchDisp") or it.get("exchange") or "", "type": qt,
        })
    return out


async def _naver_kr_search(q: str, limit: int) -> list[dict]:
    """네이버 금융 자동완성 — 국내 상장 종목(주식·ETF·ETN) 한글명 검색.

    Yahoo가 인덱싱하지 못하는 단일종목 레버리지/인버스 ETF·ETN을 코드와 함께 반환한다.
    typeCode→접미사는 _NAVER_SUFFIX(KOSPI=.KS, KOSDAQ=.KQ)로 매핑하고, 그 외 시장(KONEX 등
    /quote 미해석)은 제외. 해외(nationCode != KOR)도 Yahoo 경로가 담당하므로 제외. 실패 시 빈 리스트.
    """
    params = {"q": q, "target": "stock", "st": "1"}
    try:
        session = _get_http()
        async with session.get(_NAVER_AC_URL, params=params, headers=_NAVER_HEADERS,
                               timeout=aiohttp.ClientTimeout(total=8)) as resp:
            if resp.status != 200:
                return []
            data = await resp.json(content_type=None)
    except Exception as exc:
        logger.warning("naver_search_failed", error=str(exc)[:120])
        return []
    out: list[dict] = []
    for it in data.get("items", []):
        if str(it.get("nationCode") or "").upper() != "KOR":
            continue  # 국내 상장만 — 해외는 Yahoo 경로
        code = str(it.get("code") or "").strip()
        name = str(it.get("name") or "").strip()
        if not code or not name:
            continue
        suffix = _NAVER_SUFFIX.get(str(it.get("typeCode") or "").upper())
        if suffix is None:
            continue  # KONEX 등 미지원 시장 — /quote 해석 불가라 노출 제외
        out.append({
            "symbol": f"{code}{suffix}", "name": name, "market": "KR",
            "exchange": it.get("typeName") or "KRX",
            "type": "ETF" if any(h in name for h in _ETP_HINTS) else "EQUITY",
        })
    return out[:limit]


@router.get("/search")
async def search_stocks(q: str = Query(..., min_length=1), limit: int = Query(12)) -> dict:
    """종목 검색 — 로컬 KR 매핑 + 네이버 금융(국내 ETF/ETN 포함) + Yahoo Finance 병합.

    국내(.KS/.KQ)는 6자리 코드 기준으로 중복 제거 — 같은 종목이 거래소 접미사만 달라 두 번
    뜨는 것 방지(로컬은 .KS 가정, 네이버는 정확한 .KS/.KQ). 네이버를 앞세워 올바른 접미사가
    살아남게 하고, KR이 가득 차도 해외(Yahoo) 결과가 보이도록 Yahoo 슬롯을 예약한다.
    """
    q = q.strip()
    if not q:
        return {"q": q, "items": []}
    limit = max(1, min(20, limit))
    kr = _kr_local_matches(q, limit)
    naver, yh = await asyncio.gather(_naver_kr_search(q, limit), _yahoo_search(q, limit))

    def _key(it: dict) -> str:
        sym = it["symbol"].upper()
        return sym.split(".")[0] if sym.endswith((".KS", ".KQ")) else sym

    merged: dict[str, dict] = {}
    yh_quota = max(2, limit // 3)          # 해외 결과 최소 노출 보장
    kr_cap = limit - yh_quota
    for it in [*naver, *kr]:               # 네이버(정확 접미사) → 로컬 KR, 단 KR은 상한까지만
        if sum(1 for v in merged.values() if v.get("market") == "KR") >= kr_cap:
            break
        merged.setdefault(_key(it), it)
    for it in yh:                          # 예약된 슬롯에 Yahoo(해외) 채움
        if len(merged) >= limit:
            break
        merged.setdefault(_key(it), it)
    for it in [*naver, *kr]:               # 남은 슬롯은 KR로 백필
        if len(merged) >= limit:
            break
        merged.setdefault(_key(it), it)
    return {"q": q, "items": list(merged.values())[:limit]}


@router.get("/quote")
async def quote_detail(symbol: str = Query(..., min_length=1)) -> dict:
    """단일 종목 시세 상세 — 추가 팝업에서 종목 선택 시 현재가/시장/등락 표시용."""
    code, kname = resolve_kr(symbol)
    sym = f"{code}.KS" if code else normalize_symbol(symbol)
    found = await fetch_quotes([sym])
    q = found[0] if found else None
    if not q or q.get("error"):
        raise HTTPException(status_code=404, detail="시세를 찾을 수 없습니다")
    rsym = str(q.get("symbol") or sym)
    market = q.get("market") or _infer_market(rsym)
    name = (kname or kr_name(rsym) or q.get("name")) if market == "KR" else (q.get("name") or rsym)
    # 프런트(StockQuote)와 키 정합 — 시세 dict는 price/change_pct를 쓰므로 매핑한다.
    return {
        "symbol": rsym, "name": name, "market": market,
        "current_price": q.get("price"),
        "day_change": q.get("change"),
        "day_change_pct": q.get("change_pct"),
        "market_label": q.get("market_label"),
        "sector": q.get("sector"),
    }


__all__ = ["router", "init"]
