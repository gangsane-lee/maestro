"""증권사 어댑터 아그리게이터 — 토스증권 우선, 실패/빈 결과면 한국투자증권(KIS) 폴백.

portfolio 라우트는 이 객체를 KISClient 자리에 그대로 주입받아 동일 인터페이스
(get_holdings / get_balance / get_trades)로 사용한다. 외부 계약은 변하지 않는다.

성능: KIS는 국내+해외(3거래소) 순차 조회로 느려, 토스가 비었을 때 매 폴링마다 KIS를
재호출하면 ~2초씩 낭비된다. KIS가 빈/실패를 주면 그 사실을 짧게 캐시(네거티브 캐시)해
폴백 비용을 억제한다 — 계좌가 채워지면 토스가 즉시 우선이라 영향 없음.
"""

from __future__ import annotations

import time
from typing import Any

import structlog

from .kis_client import KISClient
from .toss_client import TossClient

logger = structlog.get_logger()

_KIS_NEG_TTL_SEC = 60.0  # KIS가 빈/실패를 준 직후 재호출을 억제하는 시간


class BrokerClient:
    """토스 우선 + KIS 폴백 집계기 (KISClient과 동일한 공개 메서드)."""

    def __init__(self, toss: TossClient, kis: KISClient) -> None:
        self._toss = toss
        self._kis = kis
        self._kis_neg: dict[str, float] = {}  # key -> 마지막 빈/실패 monotonic ts

    def _kis_suppressed(self, key: str) -> bool:
        ts = self._kis_neg.get(key)
        return ts is not None and (time.monotonic() - ts) < _KIS_NEG_TTL_SEC

    async def get_holdings(self) -> list[dict[str, Any]]:
        items = await self._toss.get_holdings()
        if items:
            return items
        if self._kis_suppressed("holdings"):
            return []
        items = await self._kis.get_holdings()
        if not items:
            self._kis_neg["holdings"] = time.monotonic()
        return items

    async def get_balance(self) -> dict[str, Any]:
        b = await self._toss.get_balance()
        if b and (b.get("eval_amount") or b.get("total_deposit")):
            return b
        if self._kis_suppressed("balance"):
            return b  # 토스 빈 결과(0 dict) 그대로 — portfolio가 수동 집계로 폴백
        kb = await self._kis.get_balance()
        if not (kb and (kb.get("eval_amount") or kb.get("total_deposit"))):
            self._kis_neg["balance"] = time.monotonic()
            return b
        return kb

    async def get_trades(self, start_date: str | None = None, end_date: str | None = None) -> list[dict[str, Any]]:
        trades = await self._toss.get_trades(start_date=start_date, end_date=end_date)
        if trades:
            return trades
        if self._kis_suppressed("trades"):
            return []
        trades = await self._kis.get_trades(start_date=start_date, end_date=end_date)
        if not trades:
            self._kis_neg["trades"] = time.monotonic()
        return trades
