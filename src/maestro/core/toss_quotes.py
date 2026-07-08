"""토스증권 시세 어댑터 — 국장 현재가 배치 조회 (인증 불필요, 초고속).

yfinance의 국장 1분봉 배치(수 초, 레이트리밋 취약)를 대체하는 우선 경로.
GET https://wts-info-api.tossinvest.com/api/v2/stock-prices?codes=A005930,A000660
→ {"result":{"prices":[{"code":"A005930","base":전일종가,"close":현재가,"volume":…}]}}

- 코스피/코스닥 공통 'A'+6자리 코드. 무효 코드는 응답에서 제외(빈 항목).
- 실패 시 빈 dict 반환 — 호출측(core/quotes.py)이 yfinance로 폴백한다.
"""

from __future__ import annotations

from typing import Any

import httpx
import structlog

logger = structlog.get_logger()

_PRICES_URL = "https://wts-info-api.tossinvest.com/api/v2/stock-prices"
_TIMEOUT_SEC = 5.0
_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) MAESTRO/1.0"
_BATCH_MAX = 50  # 한 요청당 코드 수 상한 (URL 길이·서버 부담 보호)

# 공유 커넥션 — 6~8초 주기 라이브 갱신마다 TLS 핸드셰이크를 반복하지 않도록.
# keepalive_expiry를 호출 간격보다 길게 잡아야 실제로 연결이 재사용된다(httpx 기본 5초).
_client: httpx.AsyncClient | None = None


def _get_client() -> httpx.AsyncClient:
    global _client
    if _client is None or _client.is_closed:
        _client = httpx.AsyncClient(
            timeout=_TIMEOUT_SEC,
            headers={"User-Agent": _UA},
            limits=httpx.Limits(max_keepalive_connections=2, keepalive_expiry=30.0),
        )
    return _client


async def aclose() -> None:
    """lifespan 종료 시 커넥션 정리 (미호출도 무해 — 경고 로그만)."""
    if _client and not _client.is_closed:
        await _client.aclose()


def _to_code(symbol: str) -> str | None:
    """야후 심볼(005930.KS/.KQ) → 토스 코드(A005930). 국장 아니면 None."""
    if not (symbol.endswith(".KS") or symbol.endswith(".KQ")) or symbol.startswith("^"):
        return None
    base = symbol.split(".")[0]
    if len(base) != 6:
        return None
    return f"A{base}"


async def fetch_kr_prices(symbols: list[str]) -> dict[str, dict[str, Any]]:
    """국장 심볼들의 현재가를 토스에서 배치 조회.

    반환: {야후심볼: {"price": float, "prev_close": float, "volume": float}}.
    조회 불가/실패 심볼은 키 자체가 없다 — 호출측이 yfinance 폴백.
    """
    code_by_symbol = {s: c for s in symbols if (c := _to_code(s))}
    if not code_by_symbol:
        return {}
    symbol_by_code = {c: s for s, c in code_by_symbol.items()}

    out: dict[str, dict[str, Any]] = {}
    codes = list(symbol_by_code)
    try:
        client = _get_client()
        for i in range(0, len(codes), _BATCH_MAX):
            chunk = codes[i:i + _BATCH_MAX]
            resp = await client.get(_PRICES_URL, params={"codes": ",".join(chunk)})
            resp.raise_for_status()
            prices = ((resp.json().get("result") or {}).get("prices")) or []
            for p in prices:
                sym = symbol_by_code.get(str(p.get("code") or ""))
                close = p.get("close")
                if sym is None or close is None:
                    continue
                try:
                    out[sym] = {
                        "price": float(close),
                        "prev_close": float(p.get("base") or 0) or None,
                        "volume": float(p.get("volume") or 0),
                    }
                except (TypeError, ValueError):
                    continue
    except Exception as exc:
        logger.debug("toss_quotes_failed", error=str(exc)[:150], count=len(codes))
        return out  # 부분 성공분은 살린다
    return out


__all__ = ["fetch_kr_prices", "aclose"]
