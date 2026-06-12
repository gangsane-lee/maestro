"""관심종목 시세 어댑터 — yfinance 기반, LLM·API키 불필요.

- 한국 종목은 6자리 코드 입력 시 '.KS'(코스피) 우선, 실패하면 '.KQ'(코스닥) 시도
- 10분 모듈 캐시 — 대시보드 폴링이 외부 호출을 폭주시키지 않게
- yfinance는 동기 라이브러리 → asyncio.to_thread로 실행
"""

from __future__ import annotations

import asyncio
import re
import time
from typing import Any

import structlog

logger = structlog.get_logger()

_CACHE_TTL_SEC = 600.0
# symbol → (timestamp, quote dict)
_cache: dict[str, tuple[float, dict[str, Any]]] = {}

_KR_CODE = re.compile(r"^\d{6}$")


def normalize_symbol(raw: str) -> str:
    """사용자 입력 → yfinance 심볼. 6자리 숫자는 코스피(.KS)로 기본 매핑."""
    s = raw.strip().upper()
    if _KR_CODE.match(s):
        return f"{s}.KS"
    return s


# yahoo marketState → 한국어 라벨
_MARKET_LABEL = {
    "REGULAR": "정규장",
    "PRE": "프리장",
    "PREPRE": "프리장",
    "POST": "애프터장",
    "POSTPOST": "애프터장",
    "CLOSED": "장마감",
}


def _num(v: Any) -> float | None:
    try:
        if v is None:
            return None
        return float(v)
    except (TypeError, ValueError):
        return None


def _market_region(sym: str) -> str:
    if sym.endswith((".KS", ".KQ")):
        return "KR"
    return "US"


def _fetch_one_sync(symbol: str) -> dict[str, Any] | None:
    """단일 종목 상세 시세 (동기). 정규/프리/애프터장 가격·등락 포함. 실패 시 None."""
    import yfinance as yf

    candidates = [symbol]
    # 코스피로 못 찾으면 코스닥 폴백
    if symbol.endswith(".KS"):
        candidates.append(symbol[:-3] + ".KQ")

    for sym in candidates:
        try:
            t = yf.Ticker(sym)
            # .info는 marketState·프리/애프터 필드를 담지만 다소 무겁다 (10분 캐시로 흡수)
            info: dict[str, Any] = {}
            try:
                info = t.info or {}
            except Exception:
                info = {}

            fast = t.fast_info
            reg = _num(info.get("regularMarketPrice")) or _num(getattr(fast, "last_price", None))
            prev = (_num(info.get("regularMarketPreviousClose"))
                    or _num(getattr(fast, "previous_close", None)))
            if reg is None or not prev:
                continue

            state = str(info.get("marketState") or "REGULAR").upper()
            currency = str(info.get("currency") or getattr(fast, "currency", "") or "")
            name = info.get("shortName") or info.get("longName") or sym

            # 세션별 가격: 프리/애프터면 그 가격을, 아니면 정규장
            session_price = reg
            session_change = _num(info.get("regularMarketChange"))
            session_pct = _num(info.get("regularMarketChangePercent"))
            if state.startswith("PRE") and _num(info.get("preMarketPrice")) is not None:
                session_price = _num(info.get("preMarketPrice")) or reg
                session_change = _num(info.get("preMarketChange"))
                session_pct = _num(info.get("preMarketChangePercent"))
            elif state.startswith("POST") and _num(info.get("postMarketPrice")) is not None:
                session_price = _num(info.get("postMarketPrice")) or reg
                session_change = _num(info.get("postMarketChange"))
                session_pct = _num(info.get("postMarketChangePercent"))

            # 등락 값이 비어있으면 직접 계산 (vs 전일 종가)
            if session_change is None:
                session_change = session_price - prev
            if session_pct is None:
                session_pct = (session_change / prev * 100) if prev else 0.0

            region = _market_region(sym)
            quote_type = str(info.get("quoteType") or "").upper()
            sector = (info.get("sector")
                      or ("ETF" if quote_type == "ETF" else None)
                      or ("암호화폐" if quote_type == "CRYPTOCURRENCY" else None)
                      or info.get("category"))
            return {
                "symbol": sym,
                "ticker": sym.split(".")[0],          # 표시용 티커 (접미사 제거)
                "name": str(name)[:40],
                "market": region,                     # KR / US
                "market_state": state,
                "market_label": _MARKET_LABEL.get(state, state),
                "sector": str(sector) if sector else "기타",
                "currency": currency,
                "price": round(session_price, 4),     # 현재 세션 가격(프리/애프터 반영)
                "change": round(session_change, 4),
                "change_pct": round(session_pct, 2),
                "regular_price": round(reg, 4),       # 정규장 종가/현재가
                "prev_close": round(prev, 4),
                # 프리/애프터일 때만 채워지는 정규장 대비 표시용
                "is_extended": state not in ("REGULAR", "CLOSED"),
            }
        except Exception as exc:
            logger.debug("quote_fetch_failed", symbol=sym, error=str(exc)[:120])
    return None


async def fetch_quotes(symbols: list[str]) -> list[dict[str, Any]]:
    """여러 종목 시세 — 캐시 우선, 미스만 병렬 조회. 실패 종목은 error 표시로 포함."""
    now = time.time()
    results: dict[str, dict[str, Any]] = {}
    misses: list[str] = []

    for sym in symbols:
        cached = _cache.get(sym)
        if cached and now - cached[0] < _CACHE_TTL_SEC:
            results[sym] = cached[1]
        else:
            misses.append(sym)

    if misses:
        fetched = await asyncio.gather(
            *(asyncio.to_thread(_fetch_one_sync, s) for s in misses)
        )
        for sym, quote in zip(misses, fetched):
            if quote:
                quote["fetched_at"] = now
                _cache[sym] = (now, quote)
                results[sym] = quote
            else:
                results[sym] = {"symbol": sym, "error": "조회 실패"}

    return [results[s] for s in symbols if s in results]


async def usd_krw_rate() -> float | None:
    """USD/KRW 환율 — 보유종목 총액(원화 환산)용. 실패 시 None."""
    q = await fetch_quotes(["USDKRW=X"])
    if q and not q[0].get("error"):
        return q[0].get("price")
    return None


__all__ = ["fetch_quotes", "normalize_symbol", "usd_krw_rate"]
