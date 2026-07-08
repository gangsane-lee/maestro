"""KIS OpenAPI HTTP 어댑터 — 순수 HTTP 계층, 비즈니스 로직 없음.

core/quotes.py 패턴을 따름:
- 환경 변수 KIS_APP_KEY / KIS_APP_SECRET / KIS_ACCOUNT_NO
- 자격증명 없을 때 예외 없이 빈 결과 + structlog warning 반환
- 모든 I/O는 httpx.AsyncClient (비동기)
- 동기 블로킹 호출이 필요하면 asyncio.to_thread 사용
"""

from __future__ import annotations

import asyncio
import time
from typing import Any

import httpx
import structlog

from . import config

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


def _fnum(v: Any) -> float:
    """KIS 문자열 수치 → float. 결측/파싱 불가는 0.0 — 항목 하나의 이상값이
    보유목록 전체를 날리지 않게 한다 (해외 잔고는 '5.0000' 같은 소수 문자열 가능)."""
    try:
        return float(v) if v not in (None, "") else 0.0
    except (TypeError, ValueError):
        return 0.0


def _check_rt(data: dict[str, Any], label: str) -> None:
    """KIS는 오류(레이트리밋·토큰만료 등)도 HTTP 200 + rt_cd!='0'로 반환한다.
    검증 없이 output만 읽으면 '빈 계좌/0원 잔고'로 오인 — 예외로 승격해 로그에 남긴다."""
    rt = str(data.get("rt_cd", "0") or "0")
    if rt != "0":
        raise RuntimeError(f"KIS {label} rt_cd={rt} {str(data.get('msg1', ''))[:80]}")


class KISClient:
    """한국투자증권 OpenAPI HTTP 어댑터.

    인스턴스를 생성하고 get_holdings / get_balance / get_trades를 await.
    KIS_APP_KEY 환경변수가 없으면 모든 메서드가 빈 결과를 반환한다.
    """

    def __init__(self) -> None:
        self._app_key: str = config.kis_app_key()
        self._app_secret: str = config.kis_app_secret()
        self._account_no: str = config.kis_account_no()

        # 토큰 캐시
        self._token: str = ""
        self._token_expires_at: float = 0.0
        # 동시 폴링 시 토큰 중복 발급(thundering herd) 방지용 락 (TossClient와 동일 패턴)
        self._lock: asyncio.Lock = asyncio.Lock()

        # 자격증명 유효성 — 없으면 이후 호출을 모두 단락
        self._creds_ok: bool = bool(self._app_key and self._app_secret)

        # 공유 커넥션 — 시세분석 탭 진입 시 연속 호출의 TLS 핸드셰이크 반복 제거
        self._http: httpx.AsyncClient | None = None

        if not self._creds_ok:
            logger.warning(
                "kis_creds_missing",
                hint="Set KIS_APP_KEY / KIS_APP_SECRET env vars to enable live data",
            )

    # ── 내부 헬퍼 ─────────────────────────────────────────────────────────────

    def _client(self) -> httpx.AsyncClient:
        """지연 생성 공유 클라이언트 — 기본 20초, 짧은 호출은 per-request timeout."""
        if self._http is None or self._http.is_closed:
            self._http = httpx.AsyncClient(timeout=20.0)
        return self._http

    async def aclose(self) -> None:
        """lifespan 종료 시 커넥션 정리."""
        if self._http and not self._http.is_closed:
            await self._http.aclose()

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

        async with self._lock:
            # 락 획득 후 재확인 — 앞선 코루틴이 이미 갱신했으면 재발급 생략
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
            resp = await self._client().post(url, json=body, timeout=15.0)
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
            # return_exceptions — 한쪽(예: 해외 응답 파싱) 실패가 다른 쪽까지 지우지 않게 분리
            parts = await asyncio.gather(
                self._fetch_kr_holdings(token, cano, acnt_cd),
                self._fetch_us_holdings(token, cano, acnt_cd),
                return_exceptions=True,
            )
            out: list[dict[str, Any]] = []
            for label, part in zip(("kr", "us"), parts):
                if isinstance(part, BaseException):
                    logger.warning("kis_holdings_partial_error", part=label, error=str(part)[:200])
                else:
                    out.extend(part)
            return out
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
        resp = await self._client().get(url, headers=headers, params=params)
        resp.raise_for_status()
        data = resp.json()

        _check_rt(data, "kr_holdings")
        output1: list[dict[str, Any]] = data.get("output1", []) or []
        result: list[dict[str, Any]] = []
        for item in output1:
            qty = int(_fnum(item.get("hldg_qty")))
            if qty == 0:
                continue
            result.append(
                {
                    "symbol": item.get("pdno", ""),
                    "name": item.get("prdt_name", ""),
                    "market": "KR",
                    "quantity": qty,
                    "avg_price": _fnum(item.get("pchs_avg_pric")),
                    "current_price": _fnum(item.get("prpr")),
                    "eval_amount": _fnum(item.get("evlu_amt")),
                    "eval_pnl": _fnum(item.get("evlu_pfls_amt")),
                    "pnl_rate": _fnum(item.get("evlu_pfls_rt")),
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

        async def _one(client: httpx.AsyncClient, exchange: str) -> list[dict[str, Any]]:
            params = {
                "CANO": cano, "ACNT_PRDT_CD": acnt_cd, "OVRS_EXCG_CD": exchange,
                "TR_CRCY_CD": "USD", "CTX_AREA_FK200": "", "CTX_AREA_NK200": "",
            }
            resp = await client.get(url, headers=headers, params=params)
            resp.raise_for_status()
            data = resp.json()
            if data.get("rt_cd") != "0":
                logger.warning("kis_us_balance_rt_error", exchange=exchange,
                               rt_cd=data.get("rt_cd"), msg=str(data.get("msg1", ""))[:80])
                return []
            return data.get("output1", []) or []

        # 3개 거래소 병렬 조회 (순차 대비 ~1/3 지연) — 실패 거래소는 로그 후 부분 반환
        exchanges = ("NASD", "NYSE", "AMEX")
        client = self._client()
        for exg, chunk in zip(exchanges, await asyncio.gather(
            *(_one(client, exg) for exg in exchanges),
            return_exceptions=True,
        )):
            if isinstance(chunk, BaseException):
                logger.warning("kis_us_balance_exchange_error",
                               exchange=exg, error=str(chunk)[:150])
            elif isinstance(chunk, list):
                output1.extend(chunk)

        result: list[dict[str, Any]] = []
        for item in output1:
            # dict.get(key, "0")의 truthy 기본값("0")은 or-폴백을 무력화한다 — 키 부재 시
            # None이 되도록 기본값 없이 조회해 다음 후보 필드로 넘어가게 한다.
            qty = _fnum(item.get("cblc_qty13") or item.get("hldg_qty") or 0)
            if qty == 0:
                continue
            result.append(
                {
                    "symbol": item.get("ovrs_pdno", ""),
                    "name": item.get("ovrs_item_name", ""),
                    "market": "US",
                    "quantity": qty,
                    "avg_price": _fnum(item.get("pchs_avg_pric")),
                    "current_price": _fnum(item.get("now_pric2") or item.get("ovrs_now_pric1") or 0),
                    "eval_amount": _fnum(item.get("ovrs_stck_evlu_amt")),
                    "eval_pnl": _fnum(item.get("frcr_evlu_pfls_amt")),
                    "pnl_rate": _fnum(item.get("evlu_pfls_rt")),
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
        resp = await self._client().get(url, headers=headers, params=params)
        resp.raise_for_status()
        data = resp.json()

        _check_rt(data, "balance")
        # output2는 합계 행 (리스트의 첫 번째 항목 또는 단일 dict)
        raw2 = data.get("output2", {})
        if isinstance(raw2, list):
            summary: dict[str, Any] = raw2[0] if raw2 else {}
        else:
            summary = raw2 or {}

        total_deposit = _fnum(summary.get("dnca_tot_amt"))
        eval_amount = _fnum(summary.get("scts_evlu_amt"))
        eval_pnl = _fnum(summary.get("evlu_pfls_smtl_amt"))
        purchase_amount = _fnum(summary.get("pchs_amt_smtl_amt"))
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
        resp = await self._client().get(url, headers=headers, params=params)
        resp.raise_for_status()
        data = resp.json()

        _check_rt(data, "trades")
        output1: list[dict[str, Any]] = data.get("output1", []) or []
        result: list[dict[str, Any]] = []
        for item in output1:
            qty = int(_fnum(item.get("tot_ccld_qty")))
            if qty == 0:
                continue
            sll_buy = item.get("sll_buy_dvsn_cd", "")
            side = "SELL" if sll_buy == "01" else "BUY"
            # 기본값 없는 get — "0" 기본값이 or-폴백(ccld_avg_pric)을 막던 버그 수정
            price = _fnum(item.get("avg_prvs") or item.get("ccld_avg_pric") or 0)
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


    # ── 시세분석 (계좌 무관 — 시장 수급 탭용, 2026-07-06 라이브 검증) ──────────

    async def _quot_get(self, path: str, tr_id: str, params: dict[str, str],
                        label: str) -> dict[str, Any]:
        """시세분석 계열 공통 GET — rt_cd 검증 포함, 실패 시 예외."""
        token = await self._ensure_token()
        resp = await self._client().get(f"{_BASE_URL}{path}",
                                        headers=self._auth_headers(token, tr_id),
                                        params=params, timeout=15.0)
        resp.raise_for_status()
        data = resp.json()
        _check_rt(data, label)
        return data

    async def get_investor_flows(self, market: str = "0000", sort: str = "0",
                                 investor: str = "0") -> list[dict[str, Any]]:
        """국내기관·외국인 매매종목 가집계 TOP 30 (tr: FHPTJ04400000, 장중 추정치).

        market: 0000 전체 / 0001 코스피 / 1001 코스닥
        sort:   0 순매수 상위 / 1 순매도 상위
        investor: 0 전체 / 1 외국인 / 2 기관계
        금액 단위: KIS 응답 백만원 → 억원으로 변환해 반환.
        """
        if not self._creds_ok:
            return []
        try:
            data = await self._quot_get(
                "/uapi/domestic-stock/v1/quotations/foreign-institution-total",
                "FHPTJ04400000",
                {
                    "FID_COND_MRKT_DIV_CODE": "V", "FID_COND_SCR_DIV_CODE": "16449",
                    "FID_INPUT_ISCD": market, "FID_DIV_CLS_CODE": "1",  # 금액 기준 정렬
                    "FID_RANK_SORT_CLS_CODE": sort, "FID_ETC_CLS_CODE": investor,
                },
                "investor_flows",
            )
            out = []
            for it in data.get("output") or []:
                out.append({
                    "symbol": str(it.get("mksc_shrn_iscd") or ""),
                    "name": str(it.get("hts_kor_isnm") or ""),
                    "price": _fnum(it.get("stck_prpr")),
                    "change_pct": _fnum(it.get("prdy_ctrt")),
                    "foreign_net_eok": round(_fnum(it.get("frgn_ntby_tr_pbmn")) / 100, 1),
                    "org_net_eok": round(_fnum(it.get("orgn_ntby_tr_pbmn")) / 100, 1),
                    "foreign_net_qty": _fnum(it.get("frgn_ntby_qty")),
                    "org_net_qty": _fnum(it.get("orgn_ntby_qty")),
                })
            return out
        except Exception as exc:
            logger.warning("kis_investor_flows_error", error=str(exc)[:200])
            return []

    async def get_program_trades(self, market: str = "K",
                                 start_date: str = "", end_date: str = "") -> list[dict[str, Any]]:
        """프로그램매매 종합현황 일별 (tr: FHPPG04600001). market: K 코스피 / Q 코스닥.

        반환 행: {date, net_total_eok, net_arb_eok, net_nonarb_eok, net_rate} (억원, 최신일 우선).
        """
        if not self._creds_ok:
            return []
        try:
            end = end_date or _today_str()
            data = await self._quot_get(
                "/uapi/domestic-stock/v1/quotations/comp-program-trade-daily",
                "FHPPG04600001",
                {"FID_COND_MRKT_DIV_CODE": "J", "FID_MRKT_CLS_CODE": market,
                 "FID_INPUT_DATE_1": start_date or end, "FID_INPUT_DATE_2": end},
                "program_trades",
            )
            raw = data.get("output") or []
            if isinstance(raw, dict):
                raw = [raw]
            out = []
            for it in raw:
                d = str(it.get("stck_bsop_date") or "")
                if not d:
                    continue
                out.append({
                    "date": f"{d[:4]}-{d[4:6]}-{d[6:]}",
                    "net_total_eok": round(_fnum(it.get("whol_smtn_ntby_tr_pbmn")) / 100, 0),
                    "net_arb_eok": round(_fnum(it.get("arbt_smtn_ntby_tr_pbmn")) / 100, 0),
                    "net_nonarb_eok": round(_fnum(it.get("nabt_smtn_ntby_tr_pbmn")) / 100, 0),
                    "net_rate": _fnum(it.get("whol_ntby_tr_pbmn_rate")),
                })
            return out
        except Exception as exc:
            logger.warning("kis_program_trades_error", error=str(exc)[:200])
            return []

    async def get_market_cap_top(self, market: str = "0000") -> list[dict[str, Any]]:
        """시가총액 상위 30 (tr: FHPST01740000) — 종목 히트맵용.

        market: 0000 전체 / 0001 코스피 / 1001 코스닥.
        반환 행: {symbol, name, price, change_pct, volume, cap_eok(시총 억원), cap_share(%)}.
        """
        if not self._creds_ok:
            return []
        try:
            data = await self._quot_get(
                "/uapi/domestic-stock/v1/ranking/market-cap",
                "FHPST01740000",
                {
                    "FID_COND_MRKT_DIV_CODE": "J", "FID_COND_SCR_DIV_CODE": "20174",
                    "FID_DIV_CLS_CODE": "0", "FID_INPUT_ISCD": market,
                    "FID_TRGT_CLS_CODE": "0", "FID_TRGT_EXLS_CLS_CODE": "0",
                    "FID_INPUT_PRICE_1": "", "FID_INPUT_PRICE_2": "", "FID_VOL_CNT": "",
                },
                "market_cap_top",
            )
            out = []
            for it in data.get("output") or []:
                code = str(it.get("mksc_shrn_iscd") or "")
                if not code:
                    continue
                out.append({
                    "symbol": code,
                    "name": str(it.get("hts_kor_isnm") or code),
                    "price": _fnum(it.get("stck_prpr")),
                    "change_pct": _fnum(it.get("prdy_ctrt")),
                    "volume": _fnum(it.get("acml_vol")),
                    "cap_eok": _fnum(it.get("stck_avls")),
                    "cap_share": _fnum(it.get("mrkt_whol_avls_rlim")),
                })
            return out
        except Exception as exc:
            logger.warning("kis_market_cap_top_error", error=str(exc)[:200])
            return []

    async def get_short_sale_daily(self, code: str, start_date: str, end_date: str = "") -> list[dict[str, Any]]:
        """종목별 공매도 일별추이 (tr: FHPST04830000). code: 6자리.

        반환 행: {date, close, change_pct, short_qty, short_ratio, short_eok} (최신일 우선).
        """
        if not self._creds_ok:
            return []
        try:
            data = await self._quot_get(
                "/uapi/domestic-stock/v1/quotations/daily-short-sale",
                "FHPST04830000",
                {"FID_COND_MRKT_DIV_CODE": "J", "FID_INPUT_ISCD": code,
                 "FID_INPUT_DATE_1": start_date, "FID_INPUT_DATE_2": end_date or _today_str()},
                "short_sale",
            )
            out = []
            for it in data.get("output2") or []:
                d = str(it.get("stck_bsop_date") or "")
                if not d:
                    continue
                out.append({
                    "date": f"{d[:4]}-{d[4:6]}-{d[6:]}",
                    "close": _fnum(it.get("stck_clpr")),
                    "change_pct": _fnum(it.get("prdy_ctrt")),
                    "short_qty": _fnum(it.get("ssts_cntg_qty")),
                    "short_ratio": _fnum(it.get("ssts_vol_rlim")),          # 거래량 대비 %
                    "short_eok": round(_fnum(it.get("ssts_tr_pbmn")) / 1e8, 1),  # 원 → 억원
                })
            return out
        except Exception as exc:
            logger.warning("kis_short_sale_error", error=str(exc)[:200])
            return []

    async def get_credit_balance_daily(self, code: str, date: str = "") -> list[dict[str, Any]]:
        """종목별 신용잔고 일별추이 (tr: FHPST04760000). code: 6자리.

        반환 행: {date, close, change_pct, loan_qty(융자잔고주수), loan_rate(신용잔고율%),
                 stln_qty(대주잔고주수)} (최신일 우선).
        """
        if not self._creds_ok:
            return []
        try:
            data = await self._quot_get(
                "/uapi/domestic-stock/v1/quotations/daily-credit-balance",
                "FHPST04760000",
                {"FID_COND_MRKT_DIV_CODE": "J", "FID_INPUT_ISCD": code,
                 "FID_INPUT_DATE_1": date or _today_str(), "FID_COND_SCR_DIV_CODE": "20476"},
                "credit_balance",
            )
            out = []
            for it in data.get("output") or []:
                d = str(it.get("deal_date") or "")
                if not d:
                    continue
                out.append({
                    "date": f"{d[:4]}-{d[4:6]}-{d[6:]}",
                    "close": _fnum(it.get("stck_prpr")),
                    "change_pct": _fnum(it.get("prdy_ctrt")),
                    "loan_qty": _fnum(it.get("whol_loan_rmnd_stcn")),
                    "loan_rate": _fnum(it.get("whol_loan_rmnd_rate")),
                    "stln_qty": _fnum(it.get("whol_stln_rmnd_stcn")),
                })
            return out
        except Exception as exc:
            logger.warning("kis_credit_balance_error", error=str(exc)[:200])
            return []


# ── 유틸 ──────────────────────────────────────────────────────────────────────


def _today_str() -> str:
    """오늘 날짜 YYYYMMDD 문자열 (asyncio.to_thread 없이 직접 호출 가능한 순수 함수)."""
    import datetime

    return datetime.date.today().strftime("%Y%m%d")


__all__ = ["KISClient"]
