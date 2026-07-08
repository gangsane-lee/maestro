"""관심종목 시세 어댑터 — yfinance 기반, LLM·API키 불필요.

- 한국 종목은 6자리 코드 입력 시 '.KS'(코스피) 우선, 실패하면 '.KQ'(코스닥) 시도
- 10분 모듈 캐시 — 대시보드 폴링이 외부 호출을 폭주시키지 않게
- yfinance는 동기 라이브러리 → asyncio.to_thread로 실행
- 국장 현재가는 토스 시세(core/toss_quotes.py) 우선 — 단일 HTTP 배치로 수백 ms,
  야후 1분봉(수 초·레이트리밋 취약) 대비 빠르고 안정적. 실패 시 yfinance 폴백.
"""

from __future__ import annotations

import asyncio
import re
import time
from datetime import datetime, timedelta, timezone
from typing import Any

import structlog

from .toss_quotes import fetch_kr_prices as _toss_kr_prices

logger = structlog.get_logger()

_CACHE_TTL_SEC = 300.0    # 무거운 .info(세션상태·이름·섹터) 메타 캐시 — 세션 전환 감지용
# 현재가 갱신 주기 — 시장별 분리. 국장은 토스 배치(무인증·수백 ms)라 준실시간 유지,
# 비국장(미장·선물·환율)은 yfinance 1분봉 배치 부담이 있어 두 tick당 1회(최악 신선도 ~20초).
_LIVE_TTL_KR_SEC = 6.0
_LIVE_TTL_SEC = 12.0
# symbol → (meta_timestamp, quote dict). quote["_live_ts"]는 현재가 마지막 갱신 시각.
_cache: dict[str, tuple[float, dict[str, Any]]] = {}

# 6자리 숫자 또는 영문 포함 국내 코드(ETN·단일종목 레버리지 0193T0 등). 숫자 1개 이상 요구
# 해 순수 영문 6자리 미국 티커가 .KS로 오인되지 않게 한다.
_KR_CODE = re.compile(r"^(?=.*\d)[0-9A-Z]{6}$")

# yfinance 쿠키/crumb 캐시 무효화 시각 — 401 Invalid Crumb 회복용(과도 호출 방지 디바운스).
_last_yf_reset: float = 0.0


def _reset_yf_session() -> None:
    """yfinance 싱글톤의 쿠키/crumb를 비워 다음 호출에서 재발급하게 한다.

    Yahoo가 요청 급증으로 401 'Invalid Crumb'를 주면 캐시된 crumb가 계속 막혀 시세가
    전량 실패한다. 이때 캐시를 비우면 회복된다. 30초 디바운스로 과도한 리셋을 막는다.
    """
    global _last_yf_reset
    now = time.time()
    if now - _last_yf_reset < 30.0:
        return
    _last_yf_reset = now
    try:
        import yfinance.data as _yfdata
        inst = _yfdata.YfData()  # 싱글톤 — 같은 인스턴스 반환
        inst._crumb = None
        inst._cookie = None
        logger.info("yfinance_session_reset")
    except Exception as exc:
        logger.debug("yfinance_reset_failed", error=str(exc)[:120])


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

_KST = timezone(timedelta(hours=9))


def _is_kr_symbol(sym: str) -> bool:
    """국장 종목(.KS/.KQ) 여부 — 지수(^…)는 제외."""
    return (sym.endswith(".KS") or sym.endswith(".KQ")) and not sym.startswith("^")


def _kr_session_state() -> str:
    """KST 기준 한국 정규장(평일 09:00~15:30) 여부 → REGULAR / CLOSED.

    국장은 Yahoo가 장 마감 후에도 marketState를 PRE/PREPRE(프리장) 등으로 부정확하게 보고하고
    그에 맞춰 잘못된 preMarketPrice를 주는 사례가 있다(KRX엔 Yahoo 프리/애프터 세션이 없음).
    따라서 국장 장상태는 Yahoo가 아니라 KST 시간으로 직접 판정한다.
    """
    n = datetime.now(_KST)
    if n.weekday() >= 5:  # 토/일
        return "CLOSED"
    mins = n.hour * 60 + n.minute
    return "REGULAR" if 540 <= mins <= 930 else "CLOSED"  # 09:00 ~ 15:30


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

            is_kr = _is_kr_symbol(sym)
            # 국장은 Yahoo의 PRE/POST 보고가 부정확 → KST 시간으로 정규장/장마감만 판정.
            state = _kr_session_state() if is_kr else str(info.get("marketState") or "REGULAR").upper()
            currency = str(info.get("currency") or getattr(fast, "currency", "") or "")
            name = info.get("shortName") or info.get("longName") or sym

            # 현재가 = 가장 최근 실거래가. 프리/애프터면 그 가격, overnight(PREPRE 등)이라
            # 프리장가가 없으면 직전 애프터장 마지막가로 폴백(정규장 종가가 아니라).
            # 확장세션 등락 기준은 직전 정규장 종가(reg) — 브로커/야후 표기와 동일.
            # 국장은 확장세션이 없으므로 항상 정규 종가(reg)를 쓴다(프리/애프터 가격 무시).
            session_price = reg
            session_change = _num(info.get("regularMarketChange"))
            session_pct = _num(info.get("regularMarketChangePercent"))
            ext = None
            if not is_kr:
                pre = _num(info.get("preMarketPrice"))
                post = _num(info.get("postMarketPrice"))
                if state.startswith("PRE"):
                    ext = pre if pre is not None else post
                elif state.startswith("POST"):
                    ext = post if post is not None else pre
            if ext is not None and ext > 0:
                session_price = ext
                session_change = ext - reg
                session_pct = (session_change / reg * 100) if reg else 0.0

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


def _download_last_sync(symbols: list[str], prepost: bool) -> dict[str, float]:
    """1회 배치 다운로드로 종목별 마지막 1분봉 종가 — {symbol: last_close}. 실패는 제외.

    period="1d"는 국장(.KS/.KQ) 등에서 Yahoo가 1분봉을 빈 데이터로 반환해
    'possibly delisted' 오류가 나는 사례가 있어 period="2d"로 받는다(어제+오늘 포함,
    .iloc[-1]이 항상 최신 봉). 미장은 그대로 동작.
    """
    import yfinance as yf

    out: dict[str, float] = {}
    if not symbols:
        return out
    try:
        df = yf.download(tickers=symbols, period="2d", interval="1m", prepost=prepost,
                         group_by="ticker", threads=True, progress=False, auto_adjust=False)
    except Exception as exc:
        logger.debug("live_batch_failed", error=str(exc)[:150])
        return out
    if df is None or getattr(df, "empty", True):
        return out
    multi = len(symbols) > 1
    for sym in symbols:
        try:
            if multi:
                if sym not in df.columns.get_level_values(0):
                    continue
                col = df[sym].get("Close")
            else:
                col = df.get("Close")
            if col is None:
                continue
            closes = col.dropna()
            if not closes.empty:
                out[sym] = float(closes.iloc[-1])
        except Exception:
            continue
    return out


def _fast_last_sync(symbols: list[str]) -> dict[str, float]:
    """최후 폴백 — fast_info.last_price. 주의: 프리/애프터장에는 '정규장 종가'를 주므로
    확장세션엔 부정확할 수 있다(그래서 1분봉 다운로드 우선, 이건 정말 마지막 수단)."""
    import yfinance as yf

    out: dict[str, float] = {}
    for sym in symbols:
        try:
            lp = _num(getattr(yf.Ticker(sym).fast_info, "last_price", None))
            if lp is not None and lp > 0:
                out[sym] = lp
        except Exception:
            continue
    return out


def _fetch_live_batch_sync(symbols: list[str]) -> dict[str, float]:
    """여러 종목 최신가를 1분봉 배치로 — {symbol: last_close}.

    주식/ETF/FX는 prepost=True로 받아 **프리/애프터장 실거래가까지 정확히** 반영, 지수(^…)는
    prepost=False. 1분봉이 비는 종목은 야후가 레이트리밋(401)됐을 가능성이 크므로 **세션 리셋 후
    1분봉을 재시도**한다(확장장 정확가 확보). fast_info는 확장장에 정규종가를 주므로 최후수단만.
    """
    def _dl(syms: list[str]) -> dict[str, float]:
        idx = [s for s in syms if s.startswith("^")]
        kr = [s for s in syms if _is_kr_symbol(s)]                       # 국장 — 프리/애프터 없음
        ext = [s for s in syms if not s.startswith("^") and not _is_kr_symbol(s)]
        o = _download_last_sync(ext, True)        # 미장 등 — 프리/애프터 실거래가 반영
        o.update(_download_last_sync(kr, False))   # 국장 — 정규장 봉만(프리/애프터 노이즈 차단)
        o.update(_download_last_sync(idx, False))  # 지수
        return o

    out = _dl(symbols)
    missing = [s for s in symbols if s not in out]
    if missing:
        # 1분봉 결측 = 레이트리밋 의심 → 세션 리셋 후 다운로드 재시도(확장장 정확가)
        _reset_yf_session()
        time.sleep(1.0)
        out.update(_dl(missing))
        still = [s for s in symbols if s not in out]
        if still:  # 그래도 없으면 최후수단(정규종가일 수 있음)
            out.update(_fast_last_sync(still))
    return out


def _fetch_index_one_sync(symbol: str) -> dict[str, float | None] | None:
    """지수/원자재/환율 1종목 — fast_info로 현재가+전일종가. 실패 시 None.

    fast_info는 무거운 .info 없이 가볍고, 국장·미장·아시아 지수 모두 장중 실시간가를 준다
    (일봉 배치는 코스피·니케이 등 아시아 지수가 하루 지연되는 문제가 있어 사용하지 않는다).
    """
    import yfinance as yf

    try:
        fi = yf.Ticker(symbol).fast_info
        lp = _num(getattr(fi, "last_price", None))
        if lp is None or lp <= 0:
            return None
        return {"price": lp, "prev": _num(getattr(fi, "previous_close", None))}
    except Exception:
        return None


def _apply_live_price(quote: dict[str, Any], last: float) -> None:
    """현재가/등락 갱신 (정규·프리·애프터 공통).

    등락 기준: 정규장은 전일종가(prev_close), 프리/애프터는 직전 정규장 종가(regular_price).
    regular_price는 정규장일 때만 현재가로 갱신 — 확장세션엔 직전 정규 종가를 보존한다.
    """
    state = str(quote.get("market_state") or "REGULAR").upper()
    quote["price"] = round(last, 4)
    if state == "REGULAR":
        quote["regular_price"] = round(last, 4)
        ref = _num(quote.get("prev_close")) or 0.0
    else:  # PRE/POST: 직전 정규장 종가 대비 등락 (preMarketChange/postMarketChange와 동일 기준)
        ref = _num(quote.get("regular_price")) or _num(quote.get("prev_close")) or 0.0
    if ref:
        chg = last - ref
        quote["change"] = round(chg, 4)
        quote["change_pct"] = round(chg / ref * 100, 2)


def _needs_live_refresh(quote: dict[str, Any], meta_ts: float, now: float) -> bool:
    """현재가를 빠르게 갱신할지 — 모든 세션(NXT·정규·데이·프리·애프터·장마감) 공통, _LIVE_TTL 경과 시.

    세션을 가리지 않고 정해진 주기마다 1분봉 최신가를 다시 받아, 거래가 있는 어떤 장이든
    (예: 미국 프리/애프터) 가격이 움직이면 반영되도록 한다. 거래가 없는 구간이면 같은 값이
    반환돼 표시는 그대로 유지된다(무해).

    단, 국장(KR)이 장마감이면 라이트 갱신을 건너뛴다 — 장 마감 후엔 종가(메타의 정규 종가)가
    가장 정확하고, 1분봉/프리·애프터 노이즈로 종가가 흔들리거나 불필요한 호출이 반복되는 것을 막는다.
    """
    if quote.get("market") == "KR" and str(quote.get("market_state") or "").upper() == "CLOSED":
        return False
    live_ts = float(quote.get("_live_ts") or meta_ts)
    ttl = _LIVE_TTL_KR_SEC if quote.get("market") == "KR" else _LIVE_TTL_SEC
    return (now - live_ts) >= ttl


async def _toss_fallback_quotes(symbols: list[str]) -> dict[str, dict[str, Any]]:
    """야후 메타 조회 전면 실패 시 국장 심볼용 최소 시세 합성 (토스 배치).

    이름은 tickers.kr_name 매핑(없으면 코드), 섹터는 '기타'로 채운다 —
    시세·등락이 '조회 실패'로 전멸하는 것보다 낫다. 현재가는 이후 라이브 갱신
    주기(토스 우선)로 계속 신선하게 유지되고, 메타 캐시 만료 후 야후가
    회복되면 정식 메타(이름·섹터·장상태)로 자연 교체된다.
    """
    prices = await _toss_kr_prices(symbols)
    if not prices:
        return {}
    from .tickers import kr_name  # 지연 import — 순환 의존 방지

    state = _kr_session_state()
    out: dict[str, dict[str, Any]] = {}
    for sym, d in prices.items():
        price = float(d["price"])
        prev = float(d.get("prev_close") or 0) or None
        chg = (price - prev) if prev else 0.0
        pct = (chg / prev * 100) if prev else 0.0
        base = sym.split(".")[0]
        out[sym] = {
            "symbol": sym,
            "ticker": base,
            "name": kr_name(sym) or base,
            "market": "KR",
            "market_state": state,
            "market_label": _MARKET_LABEL.get(state, state),
            "sector": "기타",
            "currency": "KRW",
            "price": round(price, 4),
            "change": round(chg, 4),
            "change_pct": round(pct, 2),
            "regular_price": round(price, 4),
            "prev_close": round(prev, 4) if prev else None,
            "is_extended": False,
        }
    if out:
        logger.info("toss_fallback_quotes", count=len(out))
    return out


# 백그라운드 메타 보강 — 진행 중 심볼 집합(폴링 주기마다 중복 스폰 방지)
_meta_backfill: set[str] = set()


def _schedule_meta_backfill(symbols: list[str]) -> None:
    """토스 합성 시세로 먼저 응답한 국장 심볼의 메타(이름·섹터·장상태)를 야후로 보강.

    시세(price/_live_ts)는 토스 값을 보존하고 메타 필드만 병합한다 — 야후 지연가로
    현재가를 덮지 않는다. Semaphore(3)으로 .info 폭주가 백그라운드로 옮겨가는 것을 막는다.
    """
    pending = [s for s in symbols if s not in _meta_backfill]
    if not pending:
        return
    _meta_backfill.update(pending)

    async def _one(sym: str) -> None:
        try:
            async with _backfill_sem:
                quote = await asyncio.to_thread(_fetch_one_sync, sym)
            entry = _cache.get(sym)
            if not quote or entry is None:
                return
            merged = dict(entry[1])
            # 메타 필드만 병합 — 시세류(price/prev_close 등)는 토스 값 보존.
            # symbol/ticker는 _fetch_one_sync의 .KS→.KQ 재해석 결과로 정합성 회복.
            for k in ("name", "sector", "currency", "market_state", "market_label",
                      "symbol", "ticker"):
                if quote.get(k) is not None:
                    merged[k] = quote[k]
            _cache[sym] = (time.time(), merged)
        except Exception:
            pass  # 보강 실패는 조용히 — 다음 메타 캐시 만료 때 자연 재시도

    async def _run() -> None:
        try:
            await asyncio.gather(*(_one(s) for s in pending), return_exceptions=True)
        finally:
            for s in pending:
                _meta_backfill.discard(s)

    try:
        asyncio.get_running_loop().create_task(_run())
    except RuntimeError:  # 러닝 루프 밖(동기 테스트 등) — 보강 생략
        for s in pending:
            _meta_backfill.discard(s)


_backfill_sem = asyncio.Semaphore(3)


async def fetch_quotes(symbols: list[str]) -> list[dict[str, Any]]:
    """여러 종목 시세 — 2단 캐시. 무거운 .info(메타) 미스만 전체 조회하고,
    현재가는 _LIVE_TTL마다 1회 배치 다운로드로 모든 세션(정규·프리·애프터) 빠르게 갱신."""
    now = time.time()
    results: dict[str, dict[str, Any]] = {}
    misses: list[str] = []          # .info 전체 조회 필요
    live_refresh: list[str] = []    # 메타는 유효, 현재가만 라이트 갱신

    for sym in symbols:
        cached = _cache.get(sym)
        if cached and now - cached[0] < _CACHE_TTL_SEC:
            results[sym] = cached[1]
            if _needs_live_refresh(cached[1], cached[0], now):
                live_refresh.append(sym)
        else:
            misses.append(sym)

    if misses:
        # 국장 미스는 토스 배치(수백 ms)를 먼저 — 콜드 스타트에 종목당 1~2초짜리
        # .info를 수십 개 동시 발사해 crumb 401을 자초하던 N+1을 제거한다.
        # 이름·섹터 메타는 백그라운드 보강으로 자연 교체(첫 1~2 tick은 섹터 '기타').
        kr_first = [s for s in misses if _is_kr_symbol(s)]
        toss_first = await _toss_fallback_quotes(kr_first) if kr_first else {}
        info_targets = [s for s in misses if s not in toss_first]
        got: dict[str, Any] = dict(toss_first)
        if info_targets:
            fetched = dict(zip(info_targets, await asyncio.gather(
                *(asyncio.to_thread(_fetch_one_sync, s) for s in info_targets))))
            # 전량 실패(요청 급증 → crumb 401 등) → yfinance 세션 리셋 후 1회 재시도
            failed = [s for s in info_targets if not fetched.get(s)]
            if failed and len(failed) == len(info_targets):
                await asyncio.to_thread(_reset_yf_session)
                await asyncio.sleep(1.2)
                retry = dict(zip(failed, await asyncio.gather(
                    *(asyncio.to_thread(_fetch_one_sync, s) for s in failed))))
                fetched.update({k: v for k, v in retry.items() if v})
            # 야후 전면 장애에도 국장은 살린다 — 여전히 실패한 국장 심볼은 토스 시세로 최소 합성
            still_kr = [s for s in info_targets if not fetched.get(s) and _is_kr_symbol(s)]
            if still_kr:
                fetched.update(await _toss_fallback_quotes(still_kr))
            got.update({k: v for k, v in fetched.items() if v})
        if toss_first:
            _schedule_meta_backfill(list(toss_first))
        for sym in misses:
            quote = got.get(sym)
            if quote:
                quote["fetched_at"] = now
                quote["_live_ts"] = now
                _cache[sym] = (now, quote)
                results[sym] = quote
            else:
                results[sym] = {"symbol": sym, "error": "조회 실패"}

    if live_refresh:
        # 캐시 키(입력 심볼) → 실제 해석된 Yahoo 심볼(.KS/.KQ). 배치는 해석된 심볼로.
        resolved = {sym: str(results[sym].get("symbol") or sym) for sym in live_refresh}
        targets = list(dict.fromkeys(resolved.values()))
        # 국장은 토스 배치 우선(수백 ms·레이트리밋 없음) — 실패분·비국장은 yfinance 배치
        prices: dict[str, float] = {}
        kr_targets = [s for s in targets if _is_kr_symbol(s)]
        if kr_targets:
            toss = await _toss_kr_prices(kr_targets)
            prices.update({s: d["price"] for s, d in toss.items()})
        remaining = [s for s in targets if s not in prices]
        if remaining:
            prices.update(await asyncio.to_thread(_fetch_live_batch_sync, remaining))
        for sym in live_refresh:
            # 동시 요청의 캐시 무효화(clear_cache/refresh)나 세션 리셋으로 메타 캐시가
            # 사라졌을 수 있으므로 직접 인덱싱(_cache[sym]) 대신 안전하게 조회 — 없으면
            # 이번 라이트 갱신만 건너뛰고 기존 결과를 유지(다음 폴링에서 자연 복구).
            entry = _cache.get(sym)
            if entry is None:
                continue
            meta_ts = entry[0]
            last = prices.get(resolved[sym])
            if last is not None:
                quote = dict(results[sym])  # 공유 캐시 객체 직접 변형 방지
                _apply_live_price(quote, last)
                quote["_live_ts"] = now
                quote["fetched_at"] = now
                _cache[sym] = (meta_ts, quote)  # .info 메타 시각은 유지
                results[sym] = quote
            # 라이트 갱신 실패 시 기존 캐시 그대로 유지 (조용히)

    return [results[s] for s in symbols if s in results]


# 지수/원자재/환율 전용 시세 — sym → (timestamp, {price, change, change_pct, error})
# 30초 캐시: 대시보드 폴링(8초)의 대부분을 즉시 응답(지수 개요는 30초 신선도면 충분).
_IDX_TTL_SEC = 30.0
_IDX_NEG_TTL_SEC = 12.0   # 실패 심볼 재시도 억제 — 폴링 1~2회분
_idx_cache: dict[str, tuple[float, dict[str, Any]]] = {}


async def fetch_indices(symbols: list[str]) -> dict[str, dict[str, Any]]:
    """시장 지수 시세 — 무거운 .info 없이 fast_info 병렬로 빠르게(콜드 ~2초). 30초 캐시.

    이름/섹터 메타가 필요 없는 지수·원자재·환율 대시보드 전용. 캐시 미스만 fast_info 조회하고,
    전량 실패(crumb 401 등) 시 세션 리셋 후 1회 재시도. 반환: {symbol: {price, change, change_pct, error}}.
    """
    now = time.time()
    out: dict[str, dict[str, Any]] = {}
    missing: list[str] = []
    for s in symbols:
        c = _idx_cache.get(s)
        # 실패 항목은 짧은 네거티브 캐시 — 8초 폴링마다 실패 심볼이 야후를 재타격하는 것 방지
        ttl = _IDX_TTL_SEC if (c and c[1].get("error") is None) else _IDX_NEG_TTL_SEC
        if c and now - c[0] < ttl:
            out[s] = c[1]
        else:
            missing.append(s)
    if missing:
        # 공유 crumb 하나에 지수 29개 동시 버스트 → 401 리셋 루프를 밟는다 — 동시 8개로 제한
        sem = asyncio.Semaphore(8)

        async def _one_idx(s: str) -> Any:
            async with sem:
                return await asyncio.to_thread(_fetch_index_one_sync, s)

        raw = dict(zip(missing, await asyncio.gather(*(_one_idx(s) for s in missing))))
        failed = [s for s in missing if not raw.get(s)]
        if failed and len(failed) == len(missing):  # 전량 실패 → 세션 리셋 후 1회 재시도
            await asyncio.to_thread(_reset_yf_session)
            await asyncio.sleep(1.0)
            retry = dict(zip(failed, await asyncio.gather(*(_one_idx(s) for s in failed))))
            raw.update({k: v for k, v in retry.items() if v})
        for s in missing:
            d = raw.get(s)
            if d and d.get("price") is not None:
                price = float(d["price"])
                prev = d.get("prev")
                chg = (price - prev) if prev else 0.0
                pct = (chg / prev * 100) if prev else 0.0
                val = {"price": round(price, 4), "change": round(chg, 4),
                       "change_pct": round(pct, 2), "error": None}
            else:
                val = {"price": None, "change": None, "change_pct": None, "error": "조회 실패"}
            _idx_cache[s] = (now, val)  # 실패도 캐시 — 읽기 시 네거티브 TTL(12초)로 구분
            out[s] = val
    return out


def clear_cache(symbols: list[str] | None = None) -> None:
    """시세 캐시 무효화 — 수동 새로고침용. symbols=None이면 전체 비움(다음 조회 시 즉시 .info 재조회)."""
    if symbols is None:
        _cache.clear()
        _idx_cache.clear()
    else:
        for s in symbols:
            _cache.pop(s, None)
            _idx_cache.pop(s, None)


async def usd_krw_rate() -> float | None:
    """USD/KRW 환율 — 보유종목 총액(원화 환산)용. 실패 시 None."""
    q = await fetch_quotes(["USDKRW=X"])
    if q and not q[0].get("error"):
        return q[0].get("price")
    return None


# ── 가격 히스토리 (간이 라인 차트/스파크라인용) ──────────────────────────────────
_HIST_TTL_SEC = 600.0
# "symbol|range" → (timestamp, result dict)
_hist_cache: dict[str, tuple[float, dict[str, Any]]] = {}

# range_key → (yfinance period, interval). 간이 차트라 포인트 수는 가볍게.
_RANGE_MAP: dict[str, tuple[str, str]] = {
    "1d":  ("1d", "5m"),
    "5d":  ("5d", "30m"),
    "1mo": ("1mo", "1d"),
    "3mo": ("3mo", "1d"),
    "6mo": ("6mo", "1d"),
}


def _fetch_history_sync(symbol: str, period: str, interval: str) -> list[list[float]] | None:
    """종가 시계열 [[epoch_sec, close], ...] (동기). 실패 시 None. .KS→.KQ 폴백."""
    import yfinance as yf

    candidates = [symbol]
    if symbol.endswith(".KS"):
        candidates.append(symbol[:-3] + ".KQ")

    for sym in candidates:
        try:
            df = yf.Ticker(sym).history(period=period, interval=interval)
            if df is None or df.empty or "Close" not in df:
                continue
            closes = df["Close"].dropna()
            if closes.empty:
                continue
            pts = [[int(idx.timestamp()), round(float(v), 4)] for idx, v in closes.items()]
            if len(pts) >= 2:
                return pts
        except Exception as exc:
            logger.debug("history_fetch_failed", symbol=sym, error=str(exc)[:120])
    return None


async def fetch_history(symbol: str, range_key: str = "1mo") -> dict[str, Any]:
    """간이 라인 차트용 종가 시계열. 10분 캐시. 실패 시 points=[] + error."""
    period, interval = _RANGE_MAP.get(range_key, _RANGE_MAP["1mo"])
    key = f"{symbol}|{range_key}"
    now = time.time()
    cached = _hist_cache.get(key)
    if cached and now - cached[0] < _HIST_TTL_SEC:
        return cached[1]
    pts = await asyncio.to_thread(_fetch_history_sync, symbol, period, interval)
    if not pts:  # crumb 401 등으로 실패 시 세션 리셋 후 1회 재시도
        await asyncio.to_thread(_reset_yf_session)
        await asyncio.sleep(1.0)
        pts = await asyncio.to_thread(_fetch_history_sync, symbol, period, interval)
    result: dict[str, Any] = {
        "symbol": symbol,
        "range": range_key,
        "points": pts or [],
        "error": None if pts else "조회 실패",
    }
    # 실패면 캐시에 오래 남기지 않도록 짧게만 보관(다음 조회 때 재시도)
    if pts:
        _hist_cache[key] = (now, result)
    return result


__all__ = ["fetch_quotes", "fetch_indices", "fetch_history", "normalize_symbol", "usd_krw_rate", "clear_cache"]
