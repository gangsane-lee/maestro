"""시장 수급 엔드포인트 (/api/market) — 증권 탭 '시장 수급' 서브탭 데이터.

- /heatmap          S&P500 섹터 · 러셀2000(소형주) ETF 히트맵 (yfinance fast_info, 30초 캐시)
- /investor-flows   외국인·기관 순매수 TOP30 (KIS FHPTJ04400000, 장중 가집계, 5분 캐시)
- /program-trades   프로그램매매 일별 순매수 — 코스피/코스닥 (KIS FHPPG04600001, 10분 캐시)
- /stock-signals    종목별 공매도·신용잔고 일별 (KIS FHPST04830000/04760000, 10분 캐시)
- /earnings         보유·관심종목 실적 캘린더 + 어닝 서프라이즈 (yfinance earnings_dates, 12시간 캐시)

KIS 계열은 자격증명 없거나 오류 시 빈 목록 + available=False — 프론트가 안내 문구 표시.
"""

from __future__ import annotations

import asyncio
import math
import time
from datetime import date, datetime, timedelta
from typing import Any

import structlog
from fastapi import APIRouter, HTTPException, Query

from ...core.kis_client import KISClient
from ...core.quotes import fetch_indices
from ...core.storage import MissionStorage
from ...core.tickers import kr_name

logger = structlog.get_logger()
router = APIRouter(prefix="/api/market", tags=["market"])

_storage: MissionStorage | None = None
_broker: Any = None          # BrokerClient — 보유종목 심볼 수집용
_kis: KISClient | None = None


def init(storage: MissionStorage, broker: Any, kis: KISClient) -> None:
    global _storage, _broker, _kis
    _storage = storage
    _broker = broker
    _kis = kis


def _require_kis() -> KISClient:
    if _kis is None:
        raise HTTPException(status_code=503, detail="KIS 클라이언트 미초기화")
    return _kis


# ── 히트맵 구성 (심볼·표시명·근사 지수 비중) ─────────────────────────────────────
# 비중은 타일 크기용 근사값 — 정확한 지수 편입비가 아니라 시각적 상대 크기.
_SP500_SECTORS: list[tuple[str, str, float]] = [
    ("XLK", "기술", 32), ("XLF", "금융", 13), ("XLV", "헬스케어", 11),
    ("XLY", "임의소비재", 11), ("XLC", "커뮤니케이션", 9.5), ("XLI", "산업재", 8.5),
    ("XLP", "필수소비재", 5.5), ("XLE", "에너지", 3.5), ("XLU", "유틸리티", 2.5),
    ("XLB", "소재", 2), ("XLRE", "리츠", 2),
]
_RUSSELL_SECTORS: list[tuple[str, str, float]] = [
    ("PSCF", "금융", 18), ("PSCI", "산업재", 17), ("PSCT", "기술", 14),
    ("PSCH", "헬스케어", 12), ("PSCD", "임의소비재", 10), ("PSCM", "소재", 6),
    ("PSCE", "에너지", 5), ("PSCC", "필수소비재", 4), ("PSCU", "유틸리티", 3),
]
_HEAT_OVERALL = [("SPY", "S&P 500"), ("IWM", "러셀 2000")]


@router.get("/heatmap")
async def heatmap() -> dict:
    """섹터 ETF 기반 히트맵 — 미장 방향(대형/소형·섹터별)을 한눈에."""
    symbols = ([s for s, _, _ in _SP500_SECTORS] + [s for s, _, _ in _RUSSELL_SECTORS]
               + [s for s, _ in _HEAT_OVERALL])
    quotes = await fetch_indices(symbols)

    def tile(sym: str, label: str, weight: float) -> dict:
        q = quotes.get(sym) or {}
        return {"symbol": sym, "label": label, "weight": weight,
                "price": q.get("price"), "change_pct": q.get("change_pct"),
                "error": q.get("error")}

    return {
        "overall": [tile(s, n, 0) for s, n in _HEAT_OVERALL],
        "sp500": [tile(s, n, w) for s, n, w in _SP500_SECTORS],
        "russell": [tile(s, n, w) for s, n, w in _RUSSELL_SECTORS],
        "note": "S&P500=섹터 SPDR ETF · 러셀2000=소형주(S&P600) 섹터 ETF 프록시 · 등락은 전일 종가 대비",
    }


# ── 종목 히트맵 (S&P500 주요 구성종목 + KOSPI 시총 상위) ─────────────────────────
# S&P500: 대표 구성종목 ~70개 (섹터, 근사 시총 $B — 타일 크기용). 시세는 yfinance 실시간.
_SP500_STOCKS: list[tuple[str, str, str, float]] = [
    # (yahoo symbol, 표시명, 섹터, 근사시총 $B)
    ("NVDA", "NVIDIA", "기술", 3600), ("MSFT", "Microsoft", "기술", 3300),
    ("AAPL", "Apple", "기술", 3400), ("AVGO", "Broadcom", "기술", 1100),
    ("ORCL", "Oracle", "기술", 550), ("CRM", "Salesforce", "기술", 280),
    ("AMD", "AMD", "기술", 220), ("ADBE", "Adobe", "기술", 220),
    ("CSCO", "Cisco", "기술", 240), ("IBM", "IBM", "기술", 230),
    ("TXN", "Texas Instr.", "기술", 180), ("QCOM", "Qualcomm", "기술", 190),
    ("AMAT", "Applied Mat.", "기술", 150), ("MU", "Micron", "기술", 110),
    ("NOW", "ServiceNow", "기술", 180), ("PLTR", "Palantir", "기술", 170),
    ("INTC", "Intel", "기술", 90), ("INTU", "Intuit", "기술", 180),
    ("GOOGL", "Alphabet", "커뮤니케이션", 2300), ("META", "Meta", "커뮤니케이션", 1500),
    ("NFLX", "Netflix", "커뮤니케이션", 400), ("DIS", "Disney", "커뮤니케이션", 200),
    ("TMUS", "T-Mobile", "커뮤니케이션", 280), ("VZ", "Verizon", "커뮤니케이션", 170),
    ("T", "AT&T", "커뮤니케이션", 160), ("CMCSA", "Comcast", "커뮤니케이션", 150),
    ("AMZN", "Amazon", "임의소비재", 2300), ("TSLA", "Tesla", "임의소비재", 1100),
    ("HD", "Home Depot", "임의소비재", 400), ("MCD", "McDonald's", "임의소비재", 220),
    ("BKNG", "Booking", "임의소비재", 170), ("NKE", "Nike", "임의소비재", 110),
    ("LOW", "Lowe's", "임의소비재", 150), ("SBUX", "Starbucks", "임의소비재", 110),
    ("BRK-B", "Berkshire", "금융", 1000), ("JPM", "JPMorgan", "금융", 700),
    ("V", "Visa", "금융", 600), ("MA", "Mastercard", "금융", 500),
    ("BAC", "BofA", "금융", 320), ("WFC", "Wells Fargo", "금융", 250),
    ("GS", "Goldman", "금융", 180), ("MS", "Morgan Stanley", "금융", 200),
    ("AXP", "Amex", "금융", 210), ("BLK", "BlackRock", "금융", 160),
    ("LLY", "Eli Lilly", "헬스케어", 800), ("UNH", "UnitedHealth", "헬스케어", 500),
    ("JNJ", "J&J", "헬스케어", 380), ("ABBV", "AbbVie", "헬스케어", 340),
    ("MRK", "Merck", "헬스케어", 260), ("TMO", "Thermo Fisher", "헬스케어", 210),
    ("ABT", "Abbott", "헬스케어", 210), ("ISRG", "Intuitive", "헬스케어", 190),
    ("PFE", "Pfizer", "헬스케어", 150),
    ("WMT", "Walmart", "필수소비재", 700), ("PG", "P&G", "필수소비재", 400),
    ("COST", "Costco", "필수소비재", 400), ("KO", "Coca-Cola", "필수소비재", 290),
    ("PEP", "PepsiCo", "필수소비재", 230), ("PM", "Philip Morris", "필수소비재", 200),
    ("GE", "GE Aerospace", "산업재", 200), ("CAT", "Caterpillar", "산업재", 180),
    ("RTX", "RTX", "산업재", 160), ("HON", "Honeywell", "산업재", 140),
    ("BA", "Boeing", "산업재", 130), ("UNP", "Union Pacific", "산업재", 140),
    ("GEV", "GE Vernova", "산업재", 130), ("ETN", "Eaton", "산업재", 130),
    ("LMT", "Lockheed", "산업재", 110), ("DE", "Deere", "산업재", 120),
    ("XOM", "Exxon", "에너지", 480), ("CVX", "Chevron", "에너지", 270),
    ("COP", "ConocoPhillips", "에너지", 130),
    ("NEE", "NextEra", "유틸리티", 150), ("SO", "Southern", "유틸리티", 100),
    ("LIN", "Linde", "소재", 220), ("SHW", "Sherwin", "소재", 90),
    ("PLD", "Prologis", "리츠", 100), ("AMT", "Am. Tower", "리츠", 90),
]

# KOSPI 시총 상위 종목 섹터 분류 (TradingView 분류 준거, 미등록 코드는 '기타')
_KR_SECTOR: dict[str, str] = {
    "005930": "전자 기술", "000660": "전자 기술", "005935": "전자 기술",
    "009150": "전자 기술", "012450": "전자 기술", "042700": "전자 기술",
    "402340": "금융", "034730": "금융", "105560": "금융", "055550": "금융",
    "086790": "금융", "316140": "금융", "032830": "금융", "000810": "금융",
    "138040": "금융", "006800": "금융", "024110": "금융", "323410": "금융",
    "029780": "금융", "071050": "금융",
    "373220": "생산자 제조", "006400": "생산자 제조", "012330": "생산자 제조",
    "329180": "생산자 제조", "042660": "생산자 제조", "034020": "생산자 제조",
    "267260": "생산자 제조", "298040": "생산자 제조", "010120": "생산자 제조",
    "010140": "생산자 제조", "064350": "생산자 제조", "272210": "생산자 제조",
    "005380": "소비자 내구재", "000270": "소비자 내구재", "066570": "소비자 내구재",
    "161390": "소비자 내구재", "011210": "소비자 내구재",
    "207940": "의료 기술", "068270": "의료 기술", "326030": "의료 기술",
    "000100": "의료 기술", "128940": "의료 기술",
    "035420": "기술 서비스", "035720": "기술 서비스", "259960": "기술 서비스",
    "036570": "기술 서비스", "251270": "기술 서비스",
    "028260": "산업 서비스", "047040": "산업 서비스",
    "005490": "비에너지 광물", "010130": "비에너지 광물", "004020": "비에너지 광물",
    "011200": "이송/배달", "003490": "이송/배달", "086280": "이송/배달",
    "017670": "커뮤니케이션", "030200": "커뮤니케이션", "032640": "커뮤니케이션",
    "015760": "유틸리티", "036460": "유틸리티",
    "096770": "에너지 광물", "010950": "에너지 광물", "267250": "에너지 광물",
    "051910": "가공 산업", "011170": "가공 산업", "003670": "가공 산업",
    "247540": "가공 산업", "086520": "가공 산업",
    "090430": "소비재 비내구재", "051900": "소비재 비내구재", "033780": "소비재 비내구재",
    "097950": "소비재 비내구재", "271560": "소비재 비내구재",
}

_stock_heat_cache: tuple[float, dict] | None = None
_STOCK_HEAT_TTL = 60.0


def _cap_label_us(cap_b: float) -> str:
    return f"${cap_b / 1000:.1f}T" if cap_b >= 1000 else f"${cap_b:.0f}B"


def _cap_label_kr(cap_eok: float) -> str:
    return f"{cap_eok / 10000:,.1f}조" if cap_eok >= 10000 else f"{cap_eok:,.0f}억"


@router.get("/stock-heatmap")
async def stock_heatmap() -> dict:
    """종목 단위 히트맵 — S&P500 주요 구성종목(yfinance) + KOSPI 시총 상위 30(KIS).

    타일 크기(weight)=시총, 색=일간 등락. 60초 캐시.
    """
    global _stock_heat_cache
    now = time.time()
    if _stock_heat_cache and now - _stock_heat_cache[0] < _STOCK_HEAT_TTL:
        return _stock_heat_cache[1]

    us_syms = [s for s, _, _, _ in _SP500_STOCKS]
    quotes, kr_rows = await asyncio.gather(
        fetch_indices(us_syms),
        _require_kis().get_market_cap_top("0000"),
    )

    us_stocks = []
    for sym, name, sector, cap_b in _SP500_STOCKS:
        q = quotes.get(sym) or {}
        us_stocks.append({
            "symbol": sym.replace("-", "."), "name": name, "sector": sector,
            "market": "US", "yahoo": sym, "weight": cap_b,
            "cap_label": _cap_label_us(cap_b),
            "price": q.get("price"), "change_pct": q.get("change_pct"),
            "volume": None,
        })

    kr_stocks = []
    for r in kr_rows:
        kr_stocks.append({
            "symbol": r["symbol"], "name": r["name"],
            "sector": _KR_SECTOR.get(r["symbol"], "기타"),
            "market": "KR", "yahoo": f"{r['symbol']}.KS", "weight": r["cap_eok"],
            "cap_label": _cap_label_kr(r["cap_eok"]),
            "price": r["price"], "change_pct": r["change_pct"],
            "volume": r["volume"],
        })

    result = {
        "groups": [
            {"key": "sp500", "title": "S&P 500", "stocks": us_stocks},
            {"key": "kospi", "title": "KOSPI 시총 상위", "stocks": kr_stocks},
        ],
        "available": bool(kr_stocks or any(s["price"] is not None for s in us_stocks)),
    }
    if result["available"]:
        _stock_heat_cache = (now, result)
    return result


# ── KIS 계열 캐시 (모듈 수준 TTL dict — quotes.py 패턴) ─────────────────────────
_flows_cache: dict[str, tuple[float, list[dict]]] = {}
_FLOWS_TTL = 300.0
_prog_cache: dict[str, tuple[float, list[dict]]] = {}
_PROG_TTL = 600.0
_sig_cache: dict[str, tuple[float, dict]] = {}
_SIG_TTL = 600.0


@router.get("/investor-flows")
async def investor_flows(market: str = Query(default="0000"),
                         sort: str = Query(default="0"),
                         investor: str = Query(default="0")) -> dict:
    """외국인·기관 순매수/순매도 TOP30 (장중 가집계). market: 0000 전체/0001 코스피/1001 코스닥."""
    if market not in ("0000", "0001", "1001") or sort not in ("0", "1") \
            or investor not in ("0", "1", "2"):
        raise HTTPException(status_code=400, detail="잘못된 파라미터")
    key = f"{market}|{sort}|{investor}"
    now = time.time()
    cached = _flows_cache.get(key)
    if cached and now - cached[0] < _FLOWS_TTL:
        return {"items": cached[1], "available": bool(cached[1]), "cached_at": cached[0]}
    items = await _require_kis().get_investor_flows(market=market, sort=sort, investor=investor)
    if items:  # 실패(빈 목록)는 캐시하지 않음 — 다음 폴링에서 재시도
        _flows_cache[key] = (now, items)
    return {"items": items, "available": bool(items), "cached_at": now}


@router.get("/program-trades")
async def program_trades(days: int = Query(default=15, ge=1, le=60)) -> dict:
    """프로그램매매 일별 순매수(억원) — 코스피·코스닥 각각 최근 days일."""
    key = f"prog|{days}"
    now = time.time()
    cached = _prog_cache.get(key)
    if cached and now - cached[0] < _PROG_TTL:
        return {"markets": cached[1], "available": bool(cached[1])}
    start = (date.today() - timedelta(days=days * 2)).strftime("%Y%m%d")  # 휴장일 여유
    kis = _require_kis()
    kospi, kosdaq = await asyncio.gather(
        kis.get_program_trades(market="K", start_date=start),
        kis.get_program_trades(market="Q", start_date=start),
    )
    markets = [
        {"market": "KOSPI", "rows": kospi[:days]},
        {"market": "KOSDAQ", "rows": kosdaq[:days]},
    ]
    ok = bool(kospi or kosdaq)
    if ok:
        _prog_cache[key] = (now, markets)
    return {"markets": markets, "available": ok}


@router.get("/stock-signals")
async def stock_signals(symbol: str = Query(...)) -> dict:
    """종목별 공매도·신용잔고 일별 (최근 ~25거래일) — 수급 과열·청산 리스크 신호."""
    code = symbol.split(".")[0].strip()
    if not (len(code) == 6 and any(c.isdigit() for c in code)):
        raise HTTPException(status_code=400, detail="국내 종목(6자리 코드)만 지원합니다")
    now = time.time()
    cached = _sig_cache.get(code)
    if cached and now - cached[0] < _SIG_TTL:
        return cached[1]
    start = (date.today() - timedelta(days=45)).strftime("%Y%m%d")
    kis = _require_kis()
    short, credit = await asyncio.gather(
        kis.get_short_sale_daily(code, start_date=start),
        kis.get_credit_balance_daily(code),
    )
    result = {
        "symbol": code, "name": kr_name(code) or code,
        "short": short[:25], "credit": credit[:25],
        "available": bool(short or credit),
    }
    if result["available"]:
        _sig_cache[code] = (now, result)
    return result


# ── 실적 캘린더 (yfinance earnings_dates) ────────────────────────────────────────
_earn_cache: dict[str, tuple[float, dict | None]] = {}   # symbol → (ts, entry|None)
_EARN_TTL = 12 * 3600.0


def _fetch_earnings_sync(symbol: str) -> dict | None:
    """단일 종목 실적 일정/서프라이즈 (동기, yfinance). 데이터 없으면 None.

    반환: {symbol, next_date, next_eps_est, last_date, last_eps_est, last_eps, surprise_pct}
    """
    import yfinance as yf

    # 조회 오류(네트워크·레이트리밋·의존성)는 예외로 올려 캐시하지 않는다 —
    # '데이터 없음'(None)만 12시간 캐시. 아니면 일시 장애가 반나절 고착된다.
    df = yf.Ticker(symbol).get_earnings_dates(limit=12)
    if df is None or df.empty:
        return None

    def _f(v: Any) -> float | None:
        try:
            f = float(v)
            return None if math.isnan(f) else f
        except (TypeError, ValueError):
            return None

    today = datetime.now().date()
    upcoming: list[tuple[date, Any]] = []
    past: list[tuple[date, Any]] = []
    for ts, row in df.iterrows():
        try:
            d = ts.date()
        except Exception:
            continue
        (upcoming if d >= today else past).append((d, row))
    upcoming.sort(key=lambda x: x[0])
    past.sort(key=lambda x: x[0], reverse=True)

    out: dict[str, Any] = {"symbol": symbol, "next_date": None, "next_eps_est": None,
                           "last_date": None, "last_eps_est": None, "last_eps": None,
                           "surprise_pct": None}
    if upcoming:
        d, row = upcoming[0]
        out["next_date"] = d.isoformat()
        out["next_eps_est"] = _f(row.get("EPS Estimate"))
    # 최근 '발표 완료'(Reported EPS 존재) 분기 — 어닝 서프라이즈
    for d, row in past:
        if _f(row.get("Reported EPS")) is not None:
            out["last_date"] = d.isoformat()
            out["last_eps_est"] = _f(row.get("EPS Estimate"))
            out["last_eps"] = _f(row.get("Reported EPS"))
            out["surprise_pct"] = _f(row.get("Surprise(%)"))
            break
    if out["next_date"] is None and out["last_date"] is None:
        return None
    return out


async def _earnings_for(symbols: list[str]) -> list[dict]:
    """심볼별 12시간 캐시 + 미스만 yfinance 병렬 조회(동시 6개 제한)."""
    now = time.time()
    misses = [s for s in symbols if not (c := _earn_cache.get(s)) or now - c[0] >= _EARN_TTL]
    if misses:
        sem = asyncio.Semaphore(6)

        async def one(sym: str) -> None:
            async with sem:
                try:
                    entry = await asyncio.to_thread(_fetch_earnings_sync, sym)
                except Exception as exc:
                    logger.debug("earnings_fetch_failed", symbol=sym, error=str(exc)[:120])
                    return  # 오류는 캐시하지 않음 — 다음 조회에서 재시도
            _earn_cache[sym] = (now, entry)

        await asyncio.gather(*(one(s) for s in misses))
    out = []
    for s in symbols:
        c = _earn_cache.get(s)
        if c and c[1]:
            out.append(c[1])
    return out


@router.get("/earnings")
async def earnings_calendar() -> dict:
    """보유 + 관심종목의 실적 발표 일정·어닝 서프라이즈.

    yfinance earnings_dates 기반 — 미장 위주(국장 .KS는 데이터 있는 종목만).
    d_day는 다음 발표일 기준(오늘=0). name은 보유/워치 라벨 → 한글명 → 심볼 순.
    """
    if _storage is None or _broker is None:
        raise HTTPException(status_code=503, detail="미초기화")

    # 심볼 수집: 보유종목(브로커) + 관심종목(워치) — 중복 제거, 이름 매핑 유지
    names: dict[str, str] = {}
    try:
        for h in await _broker.get_holdings():
            sym = str(h.get("symbol") or "")
            if not sym:
                continue
            full = f"{sym}.KS" if (len(sym) == 6 and any(c.isdigit() for c in sym)) else sym
            names.setdefault(full, str(h.get("name") or sym))
    except Exception as exc:
        logger.warning("earnings_holdings_failed", error=str(exc)[:120])
    try:
        for w in await _storage.list_ticker_watches():
            sym = str(w.get("symbol") or "")
            if sym:
                names.setdefault(sym, str(w.get("label") or sym))
    except Exception as exc:
        logger.warning("earnings_watches_failed", error=str(exc)[:120])

    if not names:
        return {"items": [], "available": False}

    rows = await _earnings_for(list(names))
    today = datetime.now().date()
    for r in rows:
        r["name"] = kr_name(r["symbol"]) or names.get(r["symbol"], r["symbol"])
        if r.get("next_date"):
            r["d_day"] = (date.fromisoformat(r["next_date"]) - today).days
        else:
            r["d_day"] = None
    # 다음 발표일 임박 순 → 발표일 없는 종목(서프라이즈만)은 뒤로
    rows.sort(key=lambda r: (r["d_day"] is None, r["d_day"] if r["d_day"] is not None else 0))
    return {"items": rows, "available": True, "checked": len(names)}


__all__ = ["router", "init"]
