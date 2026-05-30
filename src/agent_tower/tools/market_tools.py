"""시장 데이터 도구: pykrx (한국), yfinance (미국), pyupbit (업비트)."""

from __future__ import annotations

import json
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import structlog

logger = structlog.get_logger()

MARKET_TOOLS: list[dict[str, Any]] = [
    {
        "name": "get_kr_stock",
        "description": "한국 주식 OHLCV 데이터를 pykrx로 가져옵니다.",
        "input_schema": {
            "type": "object",
            "properties": {
                "ticker":     {"type": "string", "description": "종목 코드 (예: 005930)"},
                "start_date": {"type": "string", "description": "시작일 YYYYMMDD"},
                "end_date":   {"type": "string", "description": "종료일 YYYYMMDD (기본: 오늘)"},
                "save_path":  {"type": "string", "description": "CSV 저장 경로 (선택)"},
            },
            "required": ["ticker", "start_date"],
        },
    },
    {
        "name": "get_us_stock",
        "description": "미국 주식 OHLCV 데이터를 yfinance로 가져옵니다.",
        "input_schema": {
            "type": "object",
            "properties": {
                "ticker":    {"type": "string", "description": "티커 (예: AAPL, SPY)"},
                "period":    {"type": "string", "description": "기간 (1d/5d/1mo/3mo/6mo/1y/2y/5y/10y/ytd/max)"},
                "interval":  {"type": "string", "description": "주기 (1m/5m/15m/1h/1d/1wk/1mo, 기본 1d)"},
                "save_path": {"type": "string", "description": "CSV 저장 경로 (선택)"},
            },
            "required": ["ticker", "period"],
        },
    },
    {
        "name": "get_crypto",
        "description": "업비트 암호화폐 OHLCV 데이터를 pyupbit으로 가져옵니다.",
        "input_schema": {
            "type": "object",
            "properties": {
                "ticker":    {"type": "string", "description": "마켓 코드 (예: KRW-BTC)"},
                "interval":  {"type": "string", "description": "주기 (day/week/month/minute1/minute3/...)"},
                "count":     {"type": "integer", "description": "봉 개수 (기본 200)"},
                "save_path": {"type": "string", "description": "CSV 저장 경로 (선택)"},
            },
            "required": ["ticker"],
        },
    },
    {
        "name": "list_kr_tickers",
        "description": "특정 날짜의 KOSPI 또는 KOSDAQ 전체 종목 코드/이름 목록을 반환합니다.",
        "input_schema": {
            "type": "object",
            "properties": {
                "market": {"type": "string", "description": "KOSPI 또는 KOSDAQ (기본 KOSPI)"},
                "date":   {"type": "string", "description": "날짜 YYYYMMDD (기본: 최근 거래일)"},
            },
            "required": [],
        },
    },
]


# ── 실행 함수 ─────────────────────────────────────────────────────────────────

def _save_df(df: Any, save_path: str, working_dir: Path) -> str:
    p = Path(save_path)
    if not p.is_absolute():
        p = working_dir / p
    p.parent.mkdir(parents=True, exist_ok=True)
    df.to_csv(str(p))
    return str(p)


def _get_kr_stock(
    ticker: str,
    start_date: str,
    end_date: str | None,
    save_path: str | None,
    working_dir: Path,
) -> str:
    try:
        from pykrx import stock  # type: ignore[import]
    except ImportError:
        return "[오류] pykrx 미설치: pip install pykrx"

    end = end_date or datetime.today().strftime("%Y%m%d")
    try:
        df = stock.get_market_ohlcv_by_date(start_date, end, ticker)
    except Exception as exc:
        return f"[오류] pykrx 데이터 조회 실패: {exc}"

    if df.empty:
        return f"데이터 없음: {ticker} ({start_date}~{end})"

    saved = ""
    if save_path:
        saved = f"\n저장 경로: {_save_df(df, save_path, working_dir)}"

    head = df.tail(5).to_string()
    return f"종목 {ticker} ({start_date}~{end}), {len(df)}일\n최근 5일:\n{head}{saved}"


def _get_us_stock(
    ticker: str,
    period: str,
    interval: str,
    save_path: str | None,
    working_dir: Path,
) -> str:
    try:
        import yfinance as yf  # type: ignore[import]
    except ImportError:
        return "[오류] yfinance 미설치: pip install yfinance"

    try:
        df = yf.download(ticker, period=period, interval=interval or "1d", progress=False)
    except Exception as exc:
        return f"[오류] yfinance 데이터 조회 실패: {exc}"

    if df.empty:
        return f"데이터 없음: {ticker} ({period})"

    saved = ""
    if save_path:
        saved = f"\n저장 경로: {_save_df(df, save_path, working_dir)}"

    head = df.tail(5).to_string()
    return f"티커 {ticker} ({period}, {interval}), {len(df)}행\n최근 5행:\n{head}{saved}"


def _get_crypto(
    ticker: str,
    interval: str,
    count: int,
    save_path: str | None,
    working_dir: Path,
) -> str:
    try:
        import pyupbit  # type: ignore[import]
    except ImportError:
        return "[오류] pyupbit 미설치: pip install pyupbit"

    try:
        df = pyupbit.get_ohlcv(ticker, interval=interval or "day", count=count or 200)
    except Exception as exc:
        return f"[오류] pyupbit 데이터 조회 실패: {exc}"

    if df is None or df.empty:
        return f"데이터 없음: {ticker}"

    saved = ""
    if save_path:
        saved = f"\n저장 경로: {_save_df(df, save_path, working_dir)}"

    head = df.tail(5).to_string()
    return f"마켓 {ticker} ({interval}), {len(df)}봉\n최근 5봉:\n{head}{saved}"


def _list_kr_tickers(market: str, date: str | None) -> str:
    try:
        from pykrx import stock  # type: ignore[import]
    except ImportError:
        return "[오류] pykrx 미설치"

    d = date or datetime.today().strftime("%Y%m%d")
    mkt = (market or "KOSPI").upper()
    try:
        tickers = stock.get_market_ticker_list(d, market=mkt)
        names = {t: stock.get_market_ticker_name(t) for t in tickers[:50]}
        lines = [f"{code}: {name}" for code, name in names.items()]
        suffix = f"\n...총 {len(tickers)}종목" if len(tickers) > 50 else ""
        return f"{mkt} 종목 목록 ({d}):\n" + "\n".join(lines) + suffix
    except Exception as exc:
        return f"[오류] {exc}"


def dispatch_market_tool(
    tool_name: str, tool_input: dict[str, Any], working_dir: Path
) -> str:
    try:
        if tool_name == "get_kr_stock":
            return _get_kr_stock(
                tool_input["ticker"],
                tool_input["start_date"],
                tool_input.get("end_date"),
                tool_input.get("save_path"),
                working_dir,
            )
        if tool_name == "get_us_stock":
            return _get_us_stock(
                tool_input["ticker"],
                tool_input["period"],
                tool_input.get("interval", "1d"),
                tool_input.get("save_path"),
                working_dir,
            )
        if tool_name == "get_crypto":
            return _get_crypto(
                tool_input["ticker"],
                tool_input.get("interval", "day"),
                tool_input.get("count", 200),
                tool_input.get("save_path"),
                working_dir,
            )
        if tool_name == "list_kr_tickers":
            return _list_kr_tickers(
                tool_input.get("market", "KOSPI"),
                tool_input.get("date"),
            )
    except Exception as exc:
        return f"[도구 오류] {tool_name}: {exc}"
    return f"[오류] 알 수 없는 도구: {tool_name}"
