"""KIS OpenAPI HTTP 어댑터 — 순수 HTTP 계층, 비즈니스 로직 없음.

core/quotes.py 패턴을 따름:
- 환경 변수 KIS_APP_KEY / KIS_APP_SECRET / KIS_ACCOUNT_NO
- 자격증명 없을 때 예외 없이 빈 결과 + structlog warning 반환
- 모든 I/O는 httpx.AsyncClient (비동기)
- 동기 블로킹 호출이 필요하면 asyncio.to_thread 사용
"""

from __future__ import annotations

import asyncio
import os
import time
from typing import Any

import httpx
import structlog

logger = structlog.get_logger()

_BASE_URL = "https://openapi.koreainvestment.com:9443"

# 토큰 만료 60초 전에 자동 갱신
_TOKEN_REFRESH_MARGIN_SEC = 60.0


def _empty_balance() -> dict[str, Any]:
    """자격증명 없음 / API 오류 시 반환할 기본 balance dict."""
    return {
        "total_deposit": 0.0,
        "eval_amount": 0.0,
        "eval_pnl": 0.0,
        "pnl_rate": 0.0,
    }


class KISClient:
    """한국투자증권 OpenAPI HTTP 어댑터.

    인스턴스를 생성하고 get_holdings / get_balance / get_trades를 await.
    KIS_APP_KEY 환경변수가 없으면 모든 메서드가 빈 결과를 반환한다.
    """

    def __init__(self) -> None:
        self._app_key: str = os.environ.get("KIS_APP_KEY", "")
        self._app_secret: str = os.environ.get("KIS_APP_SECRET", "")
        self._account_no: str = os.environ.get("KIS_ACCOUNT_NO", "")

        # 토큰 캐시
        self._token: str = ""
        self._token_expires_at: float = 0.0

        # 자격증명 유효성 — 없으면 이후 호출을 모두 단락
        self._creds_ok: bool = bool(self._app_key and self._app_secret)

        if not self._creds_ok:
            logger.warning(
                "kis_creds_missing",
                hint="Set KIS_APP_KEY / KIS_APP_SECRET env vars to enable live data",
            )

    # ── 내부 헬퍼 ─────────────────────────────────────────────────────────────

    def _resolve_account(self, account_no: str | None) -> tuple[str, str]:
        """계좌번호 문자열을 (CANO 8자리, ACNT_PRDT_CD 2자리)로 분리."""
        raw = (account_no or self._account_no).strip().replace("-", "")
        if len(raw) < 10:
            return raw.ljust(8, "0")[:8], "01"
        return raw[:8], raw[8:10]

    def _common_headers(self) -> dict[str, str]:
        """KIS API 공통 헤더 (토큰 제외)."""
        return {
            "content-type": "application/json; charset=utf-8",
            "appkey": self._app_key,
            "appsecret": self._app_secret,
        }

    async def _ensure_token(self) -> str:
        """유효한 Bearer 토큰 반환. 만료 임박 시 자동 갱신."""
        now = time.time()
        if self._token and now < self._token_expires_at - _TOKEN_REFRESH_MARGIN_SEC:
            return self._token

        logger.info("kis_token_refresh", reason="expired_or_missing")
        url = f"{_BASE_URL}/oauth2/tokenP"
        body = {
            "grant_type": "client_credentials",
            "appkey": self._app_key,
            "appsecret": self._app_secret,
        }
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.post(url, json=body)
            resp.raise_for_status()
            data = resp.json()

        self._token = data["access_token"]
        # expires_in은 초 단위 정수 (보통 86400)
        expires_in: float = float(data.get("expires_in", 86400))
        self._token_expires_at = now + expires_in
        logger.info("kis_token_acquired", expires_in_sec=int(expires_in))
        return self._token

    def _auth_headers(self, token: str, tr_id: str) -> dict[str, str]:
        """인증 포함 KIS 요청 헤더."""
        return {
            **self._common_headers(),
            "authorization": f"Bearer {token}",
            "tr_id": tr_id,
        }

    # ── 공개 메서드 ────────────────────────────────────────────────────────────

    async def get_holdings(self, account_no: str | None = None) -> list[dict[str, Any]]:
        """국내 + 해외 보유 종목 조회.

        Returns:
            list of dicts with keys:
                symbol, name, market, quantity, avg_price, current_price,
                eval_amount, eval_pnl, pnl_rate
        """
        if not self._creds_ok:
            logger.warning("kis_get_holdings_skipped", reason="no_credentials")
            return []

        try:
            token = await self._ensure_token()
            cano, acnt_cd = self._resolve_account(account_no)
            kr_items, us_items = await asyncio.gather(
                self._fetch_kr_holdings(token, cano, acnt_cd),
                self._fetch_us_holdings(token, cano, acnt_cd),
            )
            return kr_items + us_items
        except Exception as exc:
            logger.warning("kis_get_holdings_error", error=str(exc)[:200])
            return []

    async def _fetch_kr_holdings(
        self, token: str, cano: str, acnt_cd: str
    ) -> list[dict[str, Any]]:
        """국내 주식 잔고 조회 (tr_id: TTTC8434R)."""
        url = f"{_BASE_URL}/uapi/domestic-stock/v1/trading/inquire-balance"
        params: dict[str, str] = {
            "CANO": cano,
            "ACNT_PRDT_CD": acnt_cd,
            "AFHR_FLPR_YN": "N",
            "OFL_YN": "N",
            "INQR_DVSN": "02",
            "UNPR_DVSN": "01",
            "FUND_STTL_ICLD_YN": "N",
            "FNCG_AMT_AUTO_RDPT_YN": "N",
            "PRCS_DVSN": "01",
            "CTX_AREA_FK100": "",
            "CTX_AREA_NK100": "",
        }
        headers = self._auth_headers(token, "TTTC8434R")
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(url, headers=headers, params=params)
            resp.raise_for_status()
            data = resp.json()

        output1: list[dict[str, Any]] = data.get("output1", []) or []
        result: list[dict[str, Any]] = []
        for item in output1:
            qty = int(item.get("hldg_qty", "0") or "0")
            if qty == 0:
                continue
            result.append(
                {
                    "symbol": item.get("pdno", ""),
                    "name": item.get("prdt_name", ""),
                    "market": "KR",
                    "quantity": qty,
                    "avg_price": float(item.get("pchs_avg_pric", "0") or "0"),
                    "current_price": float(item.get("prpr", "0") or "0"),
                    "eval_amount": float(item.get("evlu_amt", "0") or "0"),
                    "eval_pnl": float(item.get("evlu_pfls_amt", "0") or "0"),
                    "pnl_rate": float(item.get("evlu_pfls_rt", "0") or "0"),
                }
            )
        return result

    async def _fetch_us_holdings(
        self, token: str, cano: str, acnt_cd: str
    ) -> list[dict[str, Any]]:
        """해외 주식 잔고 조회 (tr_id: TTTS3012R).

        실전 API는 거래소별 조회 — 나스닥만 보면 NYSE/AMEX 상장 종목
        (SOXL·TSLL 등 레버리지 ETF 다수)이 누락되므로 3개 거래소를 순회 합산.
        """
        url = f"{_BASE_URL}/uapi/overseas-stock/v1/trading/inquire-balance"
        headers = self._auth_headers(token, "TTTS3012R")
        output1: list[dict[str, Any]] = []
        async with httpx.AsyncClient(timeout=20.0) as client:
            for exchange in ("NASD", "NYSE", "AMEX"):
                params: dict[str, str] = {
                    "CANO": cano,
                    "ACNT_PRDT_CD": acnt_cd,
                    "OVRS_EXCG_CD": exchange,
                    "TR_CRCY_CD": "USD",
                    "CTX_AREA_FK200": "",
                    "CTX_AREA_NK200": "",
                }
                resp = await client.get(url, headers=headers, params=params)
                resp.raise_for_status()
                data = resp.json()
                if data.get("rt_cd") != "0":
                    logger.warning(
                        "kis_us_balance_rt_error",
                        exchange=exchange, rt_cd=data.get("rt_cd"),
                        msg=str(data.get("msg1", ""))[:80],
                    )
                    continue
                output1.extend(data.get("output1", []) or [])

        result: list[dict[str, Any]] = []
        for item in output1:
            qty = int(item.get("cblc_qty13", "0") or item.get("hldg_qty", "0") or "0")
            if qty == 0:
                continue
            result.append(
                {
                    "symbol": item.get("ovrs_pdno", ""),
                    "name": item.get("ovrs_item_name", ""),
                    "market": "US",
                    "quantity": qty,
                    "avg_price": float(item.get("pchs_avg_pric", "0") or "0"),
                    "current_price": float(item.get("now_pric2", "0") or item.get("ovrs_now_pric1", "0") or "0"),
                    "eval_amount": float(item.get("ovrs_stck_evlu_amt", "0") or "0"),
                    "eval_pnl": float(item.get("frcr_evlu_pfls_amt", "0") or "0"),
                    "pnl_rate": float(item.get("evlu_pfls_rt", "0") or "0"),
                }
            )
        return result

    async def get_balance(self, account_no: str | None = None) -> dict[str, Any]:
        """계좌 잔고 요약 조회.

        Returns:
            dict with keys: total_deposit, eval_amount, eval_pnl, pnl_rate
        """
        if not self._creds_ok:
            logger.warning("kis_get_balance_skipped", reason="no_credentials")
            return _empty_balance()

        try:
            token = await self._ensure_token()
            cano, acnt_cd = self._resolve_account(account_no)
            return await self._fetch_balance_summary(token, cano, acnt_cd)
        except Exception as exc:
            logger.warning("kis_get_balance_error", error=str(exc)[:200])
            return _empty_balance()

    async def _fetch_balance_summary(
        self, token: str, cano: str, acnt_cd: str
    ) -> dict[str, Any]:
        """국내 잔고 요약 (tr_id: TTTC8434R output2 활용)."""
        url = f"{_BASE_URL}/uapi/domestic-stock/v1/trading/inquire-balance"
        params: dict[str, str] = {
            "CANO": cano,
            "ACNT_PRDT_CD": acnt_cd,
            "AFHR_FLPR_YN": "N",
            "OFL_YN": "N",
            "INQR_DVSN": "02",
            "UNPR_DVSN": "01",
            "FUND_STTL_ICLD_YN": "N",
            "FNCG_AMT_AUTO_RDPT_YN": "N",
            "PRCS_DVSN": "01",
            "CTX_AREA_FK100": "",
            "CTX_AREA_NK100": "",
        }
        headers = self._auth_headers(token, "TTTC8434R")
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(url, headers=headers, params=params)
            resp.raise_for_status()
            data = resp.json()

        # output2는 합계 행 (리스트의 첫 번째 항목 또는 단일 dict)
        raw2 = data.get("output2", {})
        if isinstance(raw2, list):
            summary: dict[str, Any] = raw2[0] if raw2 else {}
        else:
            summary = raw2 or {}

        total_deposit = float(summary.get("dnca_tot_amt", "0") or "0")
        eval_amount = float(summary.get("scts_evlu_amt", "0") or "0")
        eval_pnl = float(summary.get("evlu_pfls_smtl_amt", "0") or "0")
        purchase_amount = float(summary.get("pchs_amt_smtl_amt", "1") or "1")
        pnl_rate = (eval_pnl / purchase_amount * 100.0) if purchase_amount else 0.0

        return {
            "total_deposit": total_deposit,
            "eval_amount": eval_amount,
            "eval_pnl": eval_pnl,
            "pnl_rate": round(pnl_rate, 2),
        }

    async def get_trades(
        self,
        account_no: str | None = None,
        start_date: str = "",
        end_date: str = "",
    ) -> list[dict[str, Any]]:
        """일별 체결 내역 조회 (tr_id: TTTC8001R).

        Args:
            account_no: 계좌번호 (없으면 환경변수 KIS_ACCOUNT_NO 사용)
            start_date: 조회 시작일 YYYYMMDD (빈 문자열 → 오늘)
            end_date:   조회 종료일 YYYYMMDD (빈 문자열 → 오늘)

        Returns:
            list of dicts with keys:
                symbol, name, side, quantity, price, amount, traded_at, memo
        """
        if not self._creds_ok:
            logger.warning("kis_get_trades_skipped", reason="no_credentials")
            return []

        try:
            token = await self._ensure_token()
            cano, acnt_cd = self._resolve_account(account_no)

            # 날짜 기본값: 오늘
            today = _today_str()
            inqr_strt_dt = start_date.replace("-", "") if start_date else today
            inqr_end_dt = end_date.replace("-", "") if end_date else today

            return await self._fetch_daily_trades(
                token, cano, acnt_cd, inqr_strt_dt, inqr_end_dt
            )
        except Exception as exc:
            logger.warning("kis_get_trades_error", error=str(exc)[:200])
            return []

    async def _fetch_daily_trades(
        self,
        token: str,
        cano: str,
        acnt_cd: str,
        start_date: str,
        end_date: str,
    ) -> list[dict[str, Any]]:
        """일별 주문 체결 조회 (tr_id: TTTC8001R)."""
        url = f"{_BASE_URL}/uapi/domestic-stock/v1/trading/inquire-daily-ccld"
        params: dict[str, str] = {
            "CANO": cano,
            "ACNT_PRDT_CD": acnt_cd,
            "INQR_STRT_DT": start_date,
            "INQR_END_DT": end_date,
            "SLL_BUY_DVSN_CD": "00",   # 00=전체, 01=매도, 02=매수
            "INQR_DVSN": "00",
            "PDNO": "",
            "CCLD_DVSN": "01",
            "ORD_GNO_BRNO": "",
            "ODNO": "",
            "INQR_DVSN_3": "00",
            "INQR_DVSN_1": "",
            "CTX_AREA_FK100": "",
            "CTX_AREA_NK100": "",
        }
        headers = self._auth_headers(token, "TTTC8001R")
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(url, headers=headers, params=params)
            resp.raise_for_status()
            data = resp.json()

        output1: list[dict[str, Any]] = data.get("output1", []) or []
        result: list[dict[str, Any]] = []
        for item in output1:
            qty = int(item.get("tot_ccld_qty", "0") or "0")
            if qty == 0:
                continue
            sll_buy = item.get("sll_buy_dvsn_cd", "")
            side = "SELL" if sll_buy == "01" else "BUY"
            price = float(item.get("avg_prvs", "0") or item.get("ccld_avg_pric", "0") or "0")
            result.append(
                {
                    "symbol": item.get("pdno", ""),
                    "name": item.get("prdt_name", ""),
                    "side": side,
                    "quantity": qty,
                    "price": price,
                    "amount": round(qty * price, 2),
                    "traded_at": item.get("ord_dt", ""),
                    "memo": item.get("rjct_rson_name", ""),
                }
            )
        return result


# ── 유틸 ──────────────────────────────────────────────────────────────────────


def _today_str() -> str:
    """오늘 날짜 YYYYMMDD 문자열 (asyncio.to_thread 없이 직접 호출 가능한 순수 함수)."""
    import datetime

    return datetime.date.today().strftime("%Y%m%d")


__all__ = ["KISClient"]
