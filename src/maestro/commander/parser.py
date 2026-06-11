"""MissionParser: 자연어 임무 → TaskGraph (claude-opus-4-7 + extended thinking)."""

from __future__ import annotations

import json
import re
from pathlib import Path

import structlog

from ..agents.registry import AGENT_REGISTRY
from ..core.claude import ClaudeClient, RunOptions
from ..core.models import Task, TaskGraph
from .parser_cache import get_global_parser_cache
from .router import classify, extract_request

logger = structlog.get_logger()


def _extract_json(text: str) -> str | None:
    """JSON 블록 추출. 코드블록 우선, 없으면 balanced-brace 방식."""
    m = re.search(r"```(?:json)?\s*\n(.*?)\n```", text, re.DOTALL)
    if m:
        return m.group(1).strip()
    start = text.find("{")
    if start == -1:
        return None
    depth = 0
    for i in range(start, len(text)):
        if text[i] == "{":
            depth += 1
        elif text[i] == "}":
            depth -= 1
            if depth == 0:
                return text[start : i + 1]
    return None

_SYSTEM = """You are the MAESTRO Commander — the top-level judge of a 2-tier agent hierarchy.

HIERARCHY (hybrid delegation):
  You (Commander) judge each mission:
    SIMPLE (1-2 focused tasks)  → order worker agents DIRECTLY
    COMPLEX (3+ steps / pipeline / whole-app) → delegate ONE task to the CATEGORY ORCHESTRATOR,
      who will inspect the workspace and create the detailed worker TaskGraph itself.

CATEGORIES & AGENTS:
  [GENERAL 일반]   orchestrator: general_orch
    general:    Q&A, scripts, analysis, anything unclassified
    researcher: web/local fact-finding with sources
    writer:     polished Korean documents (reports, emails, plans)
  [DEV 코딩]       orchestrator: dev_orch
    backend, frontend, database, devops, tester(critical:false, last),
    code_reviewer(critical:false, last), docs_writer(critical:false, last)
  [INVEST 주식]    orchestrator: invest_orch
    market_data, strategy, backtester, risk_manager(critical:true), reporter(critical:false, last)
  [WEALTH 자산관리] orchestrator: wealth_orch
    budget_planner(가계 예산/현금흐름), portfolio_manager(자산배분/리밸런싱),
    tax_advisor(한국 세제 정보, critical:false), reporter(critical:false, last)

=== DOMAIN CLASSIFICATION ===
INVEST: stock/crypto trading, backtesting, quant strategy, OHLCV, technical indicators,
        Sharpe/drawdown, pykrx/yfinance/vectorbt
WEALTH: 자산배분, 리밸런싱, 노후/연금/은퇴 설계, 세금/절세/ISA/IRP, 가계 예산/저축/현금흐름
DEV:    software development, web apps, APIs, databases, CLI tools, React/FastAPI/SQL
GENERAL: research, writing, summaries, explanations, anything else or ambiguous

=== WHEN TO DELEGATE TO AN ORCHESTRATOR (single task replaces all workers) ===
  dev_orch:     full-stack builds, 3+ component changes, "전체/완성/시스템/앱/플랫폼 만들어줘"
  invest_orch:  complete quant pipeline (data → strategy → backtest → risk → report)
  wealth_orch:  종합 자산관리 요청 (예산+배분+세금 묶음, 재무 점검 전체)
  general_orch: 조사+작성 같은 다단계 일반 요청 ("~조사해서 보고서로 정리해줘")

=== WHEN TO ORDER WORKERS DIRECTLY (simple, 1-2 tasks) ===
  "FastAPI 엔드포인트 하나 추가" → backend
  "버튼 컴포넌트 만들어줘"      → frontend
  "~에 대해 조사해줘"           → researcher
  "이메일 초안 써줘"            → writer
  "RSI 전략 코드만 작성"        → strategy
  "자산배분 비중만 제안"        → portfolio_manager
  "ISA 한도 설명해줘"           → tax_advisor
  ambiguous/short               → general (ONE task, critical: true)
  RULE: informational/single-answer requests (시각, 이름, 시세, 짧은 질문) MUST be
        ONE general task — NEVER an orchestrator, NEVER multiple tasks.

=== EXECUTION RULES ===
1. Tasks in the SAME phase run IN PARALLEL; phases run SEQUENTIALLY
2. Minimize phases — batch independent work
3. risk_manager: always critical: true
4. tester, code_reviewer, docs_writer, reporter, tax_advisor: critical: false
5. context_keys: task IDs whose output this task needs (only what's truly needed)

Output ONLY valid JSON with this exact structure:
{
  "phases": [
    [
      {
        "id": "unique_task_id",
        "agent": "agent_name",
        "description": "specific, actionable description for the agent",
        "depends_on": [],
        "context_keys": [],
        "critical": true
      }
    ]
  ]
}

Example — "투두 앱 전체 만들어줘" (complex DEV → delegate):
{"phases": [[{"id": "orch_1", "agent": "dev_orch", "description": "Build complete todo app: DB schema, FastAPI CRUD API, React UI, tests", "depends_on": [], "context_keys": [], "critical": true}]]}

Example — "전기차 시장 조사해서 보고서 써줘" (complex GENERAL → delegate):
{"phases": [[{"id": "orch_g", "agent": "general_orch", "description": "전기차 시장 조사 후 한국어 보고서 작성: researcher로 자료 수집, writer로 보고서 작성", "depends_on": [], "context_keys": [], "critical": true}]]}

Example — "내 자산 전체 점검하고 절세까지 정리해줘" (complex WEALTH → delegate):
{"phases": [[{"id": "orch_w", "agent": "wealth_orch", "description": "가계 현금흐름 분석 → 자산배분 점검 → 절세 포인트 → 종합 보고서 파이프라인 계획", "depends_on": [], "context_keys": [], "critical": true}]]}

Example — "FastAPI 로그인 엔드포인트 추가해줘" (simple DEV → direct):
{"phases": [[{"id": "api_1", "agent": "backend", "description": "Add POST /auth/login endpoint with JWT token response to existing FastAPI app", "depends_on": [], "context_keys": [], "critical": true}]]}

Example — ambiguous prompt (default single task):
{"phases": [[{"id": "task_1", "agent": "general", "description": "<interpret and implement>", "depends_on": [], "context_keys": [], "critical": true}]]}
"""


def _fallback_graph(mission: str) -> TaskGraph:
    return TaskGraph(
        mission=mission,
        phases=[[Task(
            id="fallback_1",
            agent="general",
            description=mission,
            depends_on=[],
            context_keys=[],
            critical=True,
        )]],
    )


class MissionParser:
    def __init__(self, client: ClaudeClient) -> None:
        self._client = client
        # Phase 4: 모듈 수준 싱글톤 캐시 — 미션 간 공유(Commander는 미션마다 new).
        self._cache = get_global_parser_cache()

    async def parse(self, mission: str, model_override: str | None = None) -> TaskGraph:
        # Phase 4: 캐시 조회 — 히트 시 LLM 호출 없이 즉시 반환.
        # 키는 주입된 프로젝트 메모리/탭 맥락을 제거한 실제 요청 기준 —
        # 맥락이 매번 달라져도 같은 요청이면 그래프 구조는 동일하다.
        cache_key = extract_request(mission)
        cached = await self._cache.get(cache_key, model_override)
        cache_size = await self._cache.size()
        if cached is not None:
            logger.info(
                "parse_cache_hit",
                mission=mission[:80],
                model=model_override or "default",
                cache_size=cache_size,
            )
            return cached

        logger.info("parsing_mission", mission=mission[:100])
        logger.info(
            "parse_cache_miss",
            mission_len=len(mission),
            model=model_override or "default",
            cache_size=cache_size,
            cache_id=id(self._cache),
        )

        route = classify(mission)
        _HINTS = {
            "invest": "DOMAIN HINT: INVEST(주식/퀀트). Use ONE invest_orch task for complete pipelines, "
                      "or direct INVEST agents for simple single-step tasks.\n",
            "wealth": "DOMAIN HINT: WEALTH(자산관리). Use ONE wealth_orch task for 종합 요청, "
                      "or direct agents (portfolio_manager/budget_planner/tax_advisor) for focused tasks.\n",
            "dev":    "DOMAIN HINT: DEV(코딩). Use dev_orch for complex multi-component tasks, "
                      "or direct DEV agents (backend, frontend, etc.) for focused single tasks.\n",
            "general": "DOMAIN HINT: GENERAL(일반). Use general_orch for multi-step 조사+작성 요청, "
                       "or direct agents (general/researcher/writer) for single tasks.\n",
        }
        domain_hint = _HINTS.get(route.domain, _HINTS["general"])
        enriched_prompt = (
            f"{domain_hint}"
            f"Mission: {mission}\n\n"
            "Return ONLY valid JSON. No explanation."
        )

        run_opts = RunOptions(model_override=model_override) if model_override else None
        raw, _ = await self._client.run_agent(
            agent_name="commander",
            system_prompt=_SYSTEM,
            prompt=enriched_prompt,
            cwd=Path("."),
            max_turns=1,
            run_options=run_opts,
        )

        json_str = _extract_json(raw) or raw.strip()

        try:
            data = json.loads(json_str)
        except json.JSONDecodeError as exc:
            logger.error("parse_json_failed", error=str(exc), raw=raw[:500])
            return _fallback_graph(mission)

        valid_agents = set(AGENT_REGISTRY.keys())
        phases: list[list[Task]] = []

        if not isinstance(data, dict):
            logger.warning("parse_schema_root_not_dict", got_type=type(data).__name__, raw=raw[:300])
            return _fallback_graph(mission)

        phases_raw = data.get("phases", [])
        if not isinstance(phases_raw, list):
            logger.warning("parse_schema_phases_not_list", got_type=type(phases_raw).__name__, raw=raw[:300])
            return _fallback_graph(mission)

        for phase_data in phases_raw:
            if not isinstance(phase_data, list):
                logger.warning("parse_schema_phase_not_list", got_type=type(phase_data).__name__, value=str(phase_data)[:100])
                continue
            phase: list[Task] = []
            for t in phase_data:
                if not isinstance(t, dict) or "id" not in t or "description" not in t:
                    logger.warning("parse_schema_task_invalid", got_type=type(t).__name__, value=str(t)[:100])
                    continue
                agent_name = t.get("agent", "general")
                if agent_name not in valid_agents:
                    logger.warning("invalid_agent_in_parse", agent=agent_name)
                    agent_name = "general"
                phase.append(Task(
                    id=t["id"],
                    agent=agent_name,
                    description=t["description"],
                    depends_on=t.get("depends_on", []),
                    context_keys=t.get("context_keys", []),
                    critical=t.get("critical", True),
                ))
            if phase:
                phases.append(phase)

        if not phases:
            logger.info("parse_no_valid_phases_using_fallback", raw_preview=raw[:300])
            return _fallback_graph(mission)

        graph = TaskGraph(mission=mission, phases=phases)
        logger.info(
            "mission_parsed",
            phases=len(phases),
            total_tasks=len(graph.all_tasks()),
        )
        # Phase 4: 성공 graph만 캐싱. fallback은 다음 호출 시 재시도 기회 보존을 위해 캐싱 안 함.
        await self._cache.put(cache_key, model_override, graph)
        logger.info(
            "parse_cache_put",
            mission_len=len(mission),
            model=model_override or "default",
            cache_size=await self._cache.size(),
            cache_id=id(self._cache),
        )
        return graph
