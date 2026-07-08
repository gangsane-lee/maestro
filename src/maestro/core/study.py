"""경제 메모리칩(스터디북) — 기입 원문 분석 어댑터.

ClaudeClient(run_agent)로 사용자가 자유롭게 적은 메모를 '원자 단위 지식'으로 분해·분류해
구조화 JSON을 만든다. 무거운 미션 파이프라인이 아니라 분류 전용 1회 호출 —
종목 정규화·상대날짜 해석 포함. 결과는 미리보기 후 사용자가 확인/수정해 저장한다.
"""

from __future__ import annotations

import json
import re
from datetime import datetime
from pathlib import Path

import structlog

from .claude import ClaudeClient

logger = structlog.get_logger()

# 자주 쓰는 종목 별칭 → 코드/티커 (LLM 누락 시 보조 매핑)
_TICKER_HINTS = {
    "삼성전자": "005930", "삼전": "005930", "에스케이하이닉스": "000660",
    "sk하이닉스": "000660", "하이닉스": "000660", "하닉": "000660",
    "마이크론": "MU", "엔비디아": "NVDA", "엔디비아": "NVDA", "테슬라": "TSLA",
    "애플": "AAPL", "구글": "GOOGL", "아마존": "AMZN", "마이크로소프트": "MSFT",
}

_VALID_KIND = {"event", "ticker", "sector", "concept"}
_VALID_SENT = {"bull", "bear", "neutral"}

_SYSTEM = """너는 한국 개인 투자자의 '경제 메모리칩' 분석가다. 사용자가 자유롭게 적은 메모
(아이디어·찌라시·실적·뉴스·개념)를 받아, 책처럼 누적·조회하기 좋게 '원자 단위 지식'으로
분해·분류한다.

규칙:
- 한 메모에 여러 정보가 섞여 있으면 여러 entry로 분리한다.
- kind: "event"(특정 날짜 일정: 실적발표·금리결정·선거·제품출시), "ticker"(특정 종목),
  "sector"(섹터/산업 전반), "concept"(개념·테마·매크로 학습).
- ticker: 가능하면 코드/티커로 정규화(삼성전자→005930, SK하이닉스→000660, 마이크론→MU,
  엔비디아→NVDA 등). 한국 종목은 6자리 코드, 미국은 심볼. 모르면 "".
- sector: 반도체/2차전지/바이오/플랫폼/금융/에너지 등 한국어 섹터명.
- event_date: 'event'면 가급적 YYYY-MM-DD로 채운다(캘린더에 표시됨). "다음주 목요일",
  "이번달 말" 같은 상대 표현은 TODAY 기준 실제 날짜로 변환. 분기/반기만 알면 근사일로
  추정한다 — 한국 실적은 통상 1Q≈4월말, 2Q≈7월말, 3Q≈10월말, 4Q≈익년 1월말(예: "2027년
  1분기 실적"→"2027-04-30"). 미국도 분기말 익월 하순. 추정이면 body에 '(추정일)'을 적어라.
  연도조차 모를 때만 "".
- event_kind: earnings|rate|election|product|macro|other.
- 실적발표·금리결정 등 날짜성 일정은 kind="event"로 분류해 캘린더에 잡히게 한다(같은 종목의
  전망/분석 메모는 kind="ticker"). 같은 내용이 둘 다면 event와 ticker로 각각 1개씩 만들어도 된다.
- importance: 1~5. sentiment: bull|bear|neutral. tags: 핵심 키워드 한국어 배열.
- title: 짧고 명확히. summary: 1~2문장. body: 나중에 펼쳐볼 정리 마크다운(원문 핵심 보존 +
  맥락 보강). 사실과 추측을 구분하고 없는 사실을 지어내지 마라.
- 웹 검색은 하지 마라. 단, 첨부 이미지가 있으면 Read 도구로 그 파일만 열어 내용을 읽어라.
  그 외에는 주어진 내용만으로 즉시 분석해 답하라.

반드시 응답 마지막에 단 하나의 ```json 블록으로 출력:
{"entries":[{"kind":"...","title":"...","summary":"...","body":"...","ticker":"...",
"sector":"...","event_date":"...","event_kind":"...","importance":3,
"sentiment":"neutral","tags":["..."]}]}
"""


def _extract_json(text: str) -> dict:
    """응답에서 마지막 ```json 블록(없으면 중괄호 균형)으로 JSON 추출."""
    matches = re.findall(r"```json\s*(.*?)```", text, re.DOTALL)
    raw = (matches[-1] if matches else text).strip()
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        s, e = raw.find("{"), raw.rfind("}")
        if s >= 0 and e > s:
            return json.loads(raw[s:e + 1])
        raise


def _norm(e: dict) -> dict:
    kind = str(e.get("kind") or "concept").lower()
    if kind not in _VALID_KIND:
        kind = "concept"
    tkr = str(e.get("ticker") or "").strip()
    if not tkr:
        low = (str(e.get("title", "")) + str(e.get("summary", ""))).lower()
        for alias, code in _TICKER_HINTS.items():
            if alias in low:
                tkr = code
                break
    try:
        imp = max(1, min(5, int(e.get("importance") or 3)))
    except (TypeError, ValueError):
        imp = 3
    sent = str(e.get("sentiment") or "neutral").lower()
    if sent not in _VALID_SENT:
        sent = "neutral"
    return {
        "kind": kind,
        "title": str(e.get("title") or "")[:200],
        "summary": str(e.get("summary") or "")[:1000],
        "body": str(e.get("body") or ""),
        "ticker": tkr[:20],
        "sector": str(e.get("sector") or "")[:40],
        "event_date": str(e.get("event_date") or "")[:10],
        "event_kind": str(e.get("event_kind") or "")[:20],
        "importance": imp,
        "sentiment": sent,
        "tags": [str(t)[:30] for t in (e.get("tags") or []) if t][:10],
    }


async def analyze_note(raw_text: str, image_paths: list[str] | None = None) -> list[dict]:
    """원문(+이미지) → 분류된 entry 목록(정규화). 실패 시 빈 목록.

    image_paths가 주어지면 에이전트가 Read 도구로 이미지(찌라시·차트·표 캡처 등)를 열어
    내용을 함께 분석한다.
    """
    text = (raw_text or "").strip()
    imgs = [p for p in (image_paths or []) if p]
    if not text and not imgs:
        return []
    client = ClaudeClient()
    today = datetime.now().strftime("%Y-%m-%d (%A)")
    parts = [f"TODAY: {today}", ""]
    if text:
        parts += ["[사용자 메모]", text, ""]
    if imgs:
        parts += ["[첨부 이미지 — Read 도구로 각 파일을 열어 내용을 읽고 분석하라]"]
        parts += [f"- {p}" for p in imgs]
        parts += ["이미지 속 찌라시 텍스트·차트·표·종목/숫자를 추출해 메모와 함께 분류하라.", ""]
    parts.append("위 내용을 분해·분류해 JSON으로만 답하라.")
    prompt = "\n".join(parts)
    try:
        content, _cost = await client.run_agent(
            agent_name="study_analyst",
            system_prompt=_SYSTEM,
            prompt=prompt,
            cwd=Path("."),
            max_turns=5 if imgs else 3,
        )
    except Exception as exc:
        logger.warning("study_analyze_failed", error=str(exc)[:200])
        raise
    try:
        data = _extract_json(content)
    except (json.JSONDecodeError, ValueError) as exc:
        logger.warning("study_parse_failed", error=str(exc)[:150])
        return []
    entries = data.get("entries") if isinstance(data, dict) else None
    if not isinstance(entries, list):
        return []
    return [_norm(e) for e in entries if isinstance(e, dict)]


_SYNTH_SYSTEM = """너는 한국 개인 투자자의 종목 분석 비서다. 한 기업에 대해 사용자가 그동안
기록한 메모들(날짜·방향성·중요도 포함)을 받아, 기존 정보와 신규 정보를 모두 종합한 '한 눈에
보는 종합 의견'을 작성한다.

규칙:
- 시간 순서를 고려해 관점 변화(예: 강세→약세 전환)가 있으면 명시한다.
- 핵심 투자포인트·리스크·다가오는 이벤트(실적 등)를 묶어 정리한다.
- 사용자가 적은 내용에만 근거하고 없는 사실을 지어내지 마라. 웹 검색 금지.
- 한국어, 마크다운. 4~8문장 또는 불릿. 맨 위 1문장은 현재 종합 스탠스 요약."""


async def synthesize_company(name: str, entries: list[dict]) -> str:
    """같은 기업의 누적 메모들을 종합한 의견(마크다운)을 생성. 실패 시 빈 문자열."""
    if not entries:
        return ""
    lines = [f"기업: {name}", "", "[기록된 메모 — 오래된 순]"]
    for e in sorted(entries, key=lambda x: x.get("created_at") or 0):
        when = ""
        try:
            when = datetime.fromtimestamp(e.get("created_at") or 0).strftime("%Y-%m-%d")
        except (TypeError, ValueError, OSError):
            when = ""
        sent = {"bull": "강세", "bear": "약세"}.get(e.get("sentiment", ""), "중립")
        imp = "★" * max(1, min(5, int(e.get("importance") or 3)))
        title = str(e.get("title") or "")
        summary = str(e.get("summary") or "")
        body = str(e.get("body") or "")[:600]
        lines.append(f"- ({when}, {sent}, {imp}) {title} — {summary}\n  {body}")
    lines += ["", "위 메모들을 종합해 이 기업에 대한 종합 의견을 작성하라."]
    try:
        content, _cost = await ClaudeClient().run_agent(
            agent_name="study_analyst",
            system_prompt=_SYNTH_SYSTEM,
            prompt="\n".join(lines),
            cwd=Path("."),
            max_turns=2,
        )
    except Exception as exc:
        logger.warning("study_synthesize_failed", error=str(exc)[:200])
        return ""
    return (content or "").strip()


__all__ = ["analyze_note"]
