"""FastPathRouter — LLM 없이 미션을 규칙 기반으로 분류해 모델/경로/도메인을 결정한다."""

from __future__ import annotations

import re
from dataclasses import dataclass


@dataclass(frozen=True)
class RouteResult:
    path: str    # "fast" | "standard" | "complex"
    model: str   # claude 모델 ID
    reason: str  # 분류 이유 (로깅용)
    domain: str = "general"  # "general" | "dev" | "invest" | "wealth" — 파서 힌트용


# 프로젝트 메모리/탭 맥락이 미션 앞에 붙을 때 사용되는 구분자 (routes/missions.py와 동일)
_REQUEST_MARKER = "=== 현재 요청 ==="


def extract_request(mission: str) -> str:
    """주입된 맥락 블록을 제거하고 사용자의 실제 요청만 반환.

    분류·캐시 키는 반드시 이 결과를 기준으로 해야 한다 — 맥락이 붙은 전체
    텍스트로 분류하면 단순 질문도 fast path를 타지 못한다.
    """
    if _REQUEST_MARKER in mission:
        return mission.rsplit(_REQUEST_MARKER, 1)[1].strip()
    return mission.strip()


_INVEST_KW = frozenset({
    "backtest", "backtesting", "백테스트", "주식", "코인", "crypto", "bitcoin",
    "rsi", "macd", "bollinger", "sharpe", "drawdown", "strategy", "전략",
    "yfinance", "pykrx", "pyupbit", "vectorbt", "ta-lib", "indicator",
    "portfolio", "시장", "market", "ohlcv", "이동평균",
    "forex", "선물", "옵션", "futures", "equity", "etf", "종목",
    "수익률", "returns", "알파", "alpha", "팩터", "factor",
    "볼린저", "모멘텀", "momentum", "breakout", "mean reversion",
})

_WEALTH_KW = frozenset({
    "자산관리", "자산배분", "리밸런싱", "재무설계", "노후", "연금", "은퇴",
    "절세", "세금", "양도세", "배당소득", "금융소득", "isa", "irp", "연금저축",
    "예산", "가계부", "현금흐름", "저축률", "비상금", "재테크", "포트폴리오",
})

_DEV_KW = frozenset({
    "코드", "구현", "개발", "리팩토링", "버그", "api", "프론트", "백엔드",
    "react", "fastapi", "python", "typescript", "sql", "docker", "배포",
    "테스트", "함수", "클래스", "앱", "웹", "엔드포인트", "컴포넌트",
})

# 다단계 파이프라인 신호 — 이 단어가 있을 때만 invest/wealth를 opus 파서(complex)로.
# 단순 시세/정보 질의까지 opus로 보내면 파싱이 불필요하게 느려진다.
_PIPELINE_KW = frozenset({
    "백테스트", "backtest", "파이프라인", "pipeline", "전략", "strategy",
    "리밸런싱", "재무설계", "설계", "구축", "시뮬레이션", "최적화",
    "전체", "종합", "점검",
})

# 정보성 질의 패턴 — 코드/파일 산출물 없이 답만 하면 되는 요청 → fast path
_QUERY_PAT = re.compile(
    r"(몇\s*시|몇\s*개|몇\s*명|얼마|뭐야|뭔가요|무엇|뭐가|누구|언제|어디|왜|어때|"
    r"알려\s*줘|알려줘|말해\s*줘|말해줘|궁금|설명해\s*줘|설명해줘|\?|？)"
)

_SIMPLE_PATTERNS = [
    re.compile(r"^(지금|현재|오늘)\s*(몇\s*시|시간|날짜|날씨)"),
    re.compile(r"^[가-힣a-zA-Z0-9\s]{1,15}[?？]?\s*$"),  # 매우 짧은 단순 질문
]


def classify(mission: str) -> RouteResult:
    """
    미션 텍스트를 분석해 실행 경로·파서 모델·도메인 힌트를 결정한다.
    (주입된 프로젝트 메모리/탭 맥락은 무시하고 실제 요청만 분류)

    Returns:
        RouteResult with:
          path = "fast"     → 단일 에이전트 직접 실행 (파서 생략)
          path = "standard" → Sonnet 파서
          path = "complex"  → Opus 파서 (다중 의존성 파이프라인 신호가 있을 때만)
        domain은 파서의 도메인 힌트로 사용 (오케스트레이터 선택 가이드).
    """
    request = extract_request(mission)
    text = request.lower()
    words = set(re.split(r"[\s,./!?？]+", text))

    has_wealth = bool(words & _WEALTH_KW)
    has_invest = bool(words & _INVEST_KW)
    has_dev = bool(words & _DEV_KW)
    has_pipeline = bool(words & _PIPELINE_KW)

    # 단순 정보 질의 → fast path (파서 생략, general 직접 실행).
    # 도메인 키워드가 하나라도 있으면 양보 — 파서가 전문 에이전트
    # (tax_advisor, market_data 등)에 정확히 할당하는 것이 우선이다.
    if (len(request) <= 60
            and not has_dev and not has_pipeline
            and not has_wealth and not has_invest):
        if _QUERY_PAT.search(request):
            return RouteResult("fast", "claude-haiku-4-5-20251001", "info_query", domain="general")
        for pat in _SIMPLE_PATTERNS:
            if pat.match(request):
                return RouteResult("fast", "claude-haiku-4-5-20251001", "simple_pattern", domain="general")

    # WEALTH (자산관리/세금/예산) — 포트폴리오 등 겹치는 단어는 wealth 우선
    if has_wealth:
        if has_pipeline or len(request) > 80:
            return RouteResult("complex", "claude-opus-4-7", "wealth_pipeline", domain="wealth")
        return RouteResult("standard", "claude-sonnet-4-6", "wealth_keywords", domain="wealth")

    # INVEST (주식/퀀트)
    if has_invest:
        if has_pipeline or len(request) > 80:
            return RouteResult("complex", "claude-opus-4-7", "invest_pipeline", domain="invest")
        return RouteResult("standard", "claude-sonnet-4-6", "invest_keywords", domain="invest")

    # DEV (코딩)
    if has_dev:
        return RouteResult("standard", "claude-sonnet-4-6", "dev_keywords", domain="dev")

    # 기본 → 일반 도메인
    return RouteResult("standard", "claude-sonnet-4-6", "default", domain="general")
