"""토스증권 Open API HTTP 어댑터 — 순수 HTTP 계층, 비즈니스 로직 없음.

KISClient과 동일한 공개 인터페이스(get_holdings / get_balance / get_trades)를 제공해
broker 아그리게이터에서 KIS 대체/우선으로 쓸 수 있다.

- 인증: OAuth2 client_credentials → POST /oauth2/token (form) → Bearer 토큰(24h)
- 계좌/자산 API는 헤더 X-Tossinvest-Account: {accountSeq} 필요 (GET /api/v1/accounts로 발견)
- 환경 변수: TOSS_CLIENT_ID / TOSS_CLIENT_SECRET / (선택) TOSS_ACCOUNT_SEQ
- 자격증명 없으면 예외 없이 빈 결과 + structlog warning (KIS와 동일 계약)
- 문서: https://developers.tossinvest.com/docs
"""

from __future__ import annotations

import asyncio
import time
from typing import Any

import httpx
import structlog

from . import config

logger = structlog.get_logger()

_BASE_URL = "https://openapi.tossinvest.com"
_TOKEN_REFRESH_MARGIN_SEC = 60.0
_HOLD_TTL_SEC = 5.0   # holdings 응답 단기 캐시 — get_holdings/get_balance 중복 호출 합치고 버스트 완화


def _f(x: Any) -> float:
    """문자열/None 금액 → float (토스 응답은 모든 수치가 문자열)."""
    try:
        return float(x) if x not in (None, "") else 0.0
    except (TypeError, ValueError):
        return 0.0


class TossClient:
    """토스증권 OpenAPI HTTP 어댑터. get_holdings / get_balance / get_trades 제공."""

    def __init__(self) -> None:
        self._client_id: str = config.toss_client_id()
        self._client_secret: str = config.toss_client_secret()
        self._account_seq: str = config.toss_account_seq()  # 비면 자동 발견

        self._token: str = ""
        self._token_expires_at: float = 0.0
        self._lock = asyncio.Lock()
        self._hold_cache: tuple[float, dict[str, Any]] | None = None  # (ts, result)
        # 공유 커넥션 — 호출마다 TLS 핸드셰이크를 다시 하지 않도록 재사용 (8초 폴링 핫패스)
        self._http: httpx.AsyncClient | None = None

        self._creds_ok: bool = bool(self._client_id and self._client_secret)
        if not self._creds_ok:
            logger.warning(
                "toss_creds_missing",
                hint="Set TOSS_CLIENT_ID / TOSS_CLIENT_SECRET env vars to enable live data",
            )

    # ── 내부 ─────────────────────────────────────────────────────────────────
    def _client(self) -> httpx.AsyncClient:
        """지연 생성 공유 클라이언트 — 이벤트 루프 위에서 최초 사용 시 생성."""
        if self._http is None or self._http.is_closed:
            self._http = httpx.AsyncClient(timeout=20.0)
        return self._http

    async def aclose(self) -> None:
        """lifespan 종료 시 커넥션 정리."""
        if self._http and not self._http.is_closed:
            await self._http.aclose()

    async def _ensure_token(self) -> str:
        async with self._lock:
            if self._token and time.time() < self._token_expires_at - _TOKEN_REFRESH_MARGIN_SEC:
                return self._token
            resp = await self._client().post(
                f"{_BASE_URL}/oauth2/token",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
                data={
                    "grant_type": "client_credentials",
                    "client_id": self._client_id,
                    "client_secret": self._client_secret,
                },
            )
            resp.raise_for_status()
            data = resp.json()
            self._token = str(data.get("access_token") or "")
            if not self._token:
                raise RuntimeError("토스 토큰 응답에 access_token 없음")
            # expires_in 결측/0이면 만료시각이 '지금'이 되어 매 호출마다 재발급(레이트리밋 위험)
            # — 최소 1시간을 보장한다.
            expires_in = float(data.get("expires_in") or 0) or 3600.0
            self._token_expires_at = time.time() + expires_in
            logger.info("toss_token_acquired", expires_in_sec=int(expires_in))
            return self._token

    async def _account_header(self, client: httpx.AsyncClient, token: str) -> dict[str, str]:
        """X-Tossinvest-Account 헤더 — env 우선, 없으면 /accounts에서 첫 계좌 발견(캐시)."""
        if not self._account_seq:
            resp = await client.get(f"{_BASE_URL}/api/v1/accounts",
                                    headers={"Authorization": f"Bearer {token}"})
            resp.raise_for_status()
            accts = (resp.json().get("result") or [])
            if not accts:
                raise RuntimeError("토스 계좌 없음")
            self._account_seq = str(accts[0].get("accountSeq"))
            logger.info("toss_account_discovered", account_seq=self._account_seq)
        return {"Authorization": f"Bearer {token}", "X-Tossinvest-Account": self._account_seq}

    async def _get(self, client: httpx.AsyncClient, url: str, headers: dict[str, str]) -> httpx.Response:
        """GET — 일시 오류(429/5xx, 재기동 직후 토큰 전파 지연성 403)는 1회 재시도.

        공유 커넥션이 유휴 중 서버 측에서 끊긴 경우(stale keep-alive)의
        RemoteProtocolError/ConnectError도 같은 1회 재시도로 회복한다.
        """
        try:
            resp = await client.get(url, headers=headers)
        except (httpx.RemoteProtocolError, httpx.ConnectError):
            await asyncio.sleep(1.0)
            resp = await client.get(url, headers=headers)
        if resp.status_code in (403, 429) or resp.status_code >= 500:
            await asyncio.sleep(1.0)
            resp = await client.get(url, headers=headers)
        return resp

    async def _holdings_result(self, client: httpx.AsyncClient, headers: dict[str, str]) -> dict[str, Any]:
        """holdings 원본 result(dict) — 5초 캐시(같은 폴링 주기의 get_holdings+get_balance 합침)."""
        if self._hold_cache and time.time() - self._hold_cache[0] < _HOLD_TTL_SEC:
            return self._hold_cache[1]
        resp = await self._get(client, f"{_BASE_URL}/api/v1/holdings", headers)
        resp.raise_for_status()
        res = resp.json().get("result") or {}
        self._hold_cache = (time.time(), res)
        return res

    # ── 공개 메서드 (KISClient과 동일 계약) ──────────────────────────────────
    async def get_holdings(self) -> list[dict[str, Any]]:
        """보유 종목 — KIS get_holdings와 동일 키. 토스는 일별 등락(day_change_pct)까지 제공."""
        if not self._creds_ok:
            logger.warning("toss_get_holdings_skipped", reason="no_credentials")
            return []
        try:
            token = await self._ensure_token()
            client = self._client()
            headers = await self._account_header(client, token)
            items = (await self._holdings_result(client, headers)).get("items") or []
            out: list[dict[str, Any]] = []
            for it in items:
                qty = _f(it.get("quantity"))
                if qty == 0:
                    continue
                daily = it.get("dailyProfitLoss") or {}
                out.append({
                    "symbol": str(it.get("symbol") or ""),
                    "name": str(it.get("name") or it.get("symbol") or ""),
                    "market": "KR" if str(it.get("marketCountry")) == "KR" else "US",
                    "quantity": qty,
                    "avg_price": _f(it.get("averagePurchasePrice")),
                    "current_price": _f(it.get("lastPrice")),
                    "eval_amount": _f((it.get("marketValue") or {}).get("amount")),
                    "eval_pnl": _f((it.get("profitLoss") or {}).get("amount")),
                    "pnl_rate": _f((it.get("profitLoss") or {}).get("rate")),
                    "day_change_pct": _f(daily.get("rate")) if daily.get("rate") is not None else None,
                })
            return out
        except Exception as exc:
            logger.warning("toss_get_holdings_error", error=str(exc)[:200])
            return []

    async def get_balance(self) -> dict[str, Any]:
        """잔고 요약 — KIS get_balance와 동일 키 {total_deposit, eval_amount, eval_pnl, pnl_rate}."""
        if not self._creds_ok:
            return {"total_deposit": 0.0, "eval_amount": 0.0, "eval_pnl": 0.0, "pnl_rate": 0.0}
        try:
            token = await self._ensure_token()
            client = self._client()
            headers = await self._account_header(client, token)
            res = await self._holdings_result(client, headers)
            deposit = 0.0
            bp_r = await self._get(client, f"{_BASE_URL}/api/v1/buying-power?currency=KRW", headers)
            if bp_r.status_code == 200:
                deposit = _f((bp_r.json().get("result") or {}).get("cashBuyingPower"))
            mv = (res.get("marketValue") or {}).get("amount") or {}
            pl = res.get("profitLoss") or {}
            return {
                "total_deposit": deposit,
                "eval_amount": _f(mv.get("krw")),
                "eval_pnl": _f((pl.get("amount") or {}).get("krw")),
                "pnl_rate": _f(pl.get("rate")),
            }
        except Exception as exc:
            logger.warning("toss_get_balance_error", error=str(exc)[:200])
            return {"total_deposit": 0.0, "eval_amount": 0.0, "eval_pnl": 0.0, "pnl_rate": 0.0}

    async def get_trades(self, start_date: str | None = None, end_date: str | None = None) -> list[dict[str, Any]]:
        """체결/거래 내역 — 토스 Open API에 공개 체결내역 엔드포인트가 확인되지 않아 빈 목록.
        broker 아그리게이터가 KIS로 폴백한다."""
        return []
