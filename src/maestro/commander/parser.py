"""MissionParser: 자연어 임무 → TaskGraph (mission_router=claude-opus-4-8)."""

from __future__ import annotations

import json
import re
from pathlib import Path

import structlog

from ..agents.registry import AGENT_REGISTRY
from ..core.agent_disable import is_disabled
from ..core.claude import ClaudeClient
from ..core.models import Task, TaskGraph
from .context_bus import ORCHESTRATORS as _ORCHESTRATORS
from .parser_cache import get_global_parser_cache
from .router import extract_request

logger = structlog.get_logger()

def _extract_json(text: str) -> str | None:
    """JSON 블록 추출. 코드블록 우선, 없으면 balanced-brace 방식."""
    m = re.search(r"```(?:json)?\s*\n(.*?)\n```", text, re.DOTALL)
    if m:
        return m.group(1).strip()
    start = text.find("{")
    if start == -1:
        return None
    # 문자열 리터럴 내부의 { } 는 세지 않는다 (값에 중괄호가 있어도 깨지지 않도록).
    depth = 0
    in_str = False
    escape = False
    for i in range(start, len(text)):
        c = text[i]
        if in_str:
            if escape:
                escape = False
            elif c == "\\":
                escape = True
            elif c == '"':
                in_str = False
            continue
        if c == '"':
            in_str = True
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return text[start : i + 1]
    return None


def _fallback_graph(mission: str) -> TaskGraph:
    # route 파싱 실패 시 안전 기본값: general_orch에 위임 (v3 §7.4.3)
    return TaskGraph(
        mission=mission,
        phases=[[Task(
            id="route_fallback",
            agent="general_orch",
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

    def _graph_from_route(self, mission: str, data: dict) -> TaskGraph | None:
        """mission_router의 route JSON → TaskGraph.

        complex → 단일 오케스트레이터 위임 (엔진이 task_graph로 재확장).
        standard → plan의 1~2 워커를 순차 페이즈로 (2번째가 1번째 출력을 받도록).
        """
        valid = set(AGENT_REGISTRY.keys())
        complexity = data.get("complexity")

        if complexity == "complex":
            orch = data.get("orchestrator")
            if orch not in _ORCHESTRATORS:
                orch = "general_orch"  # 안전 기본값
            return TaskGraph(mission=mission, phases=[[Task(
                id="route_orch", agent=orch, description=mission,
                depends_on=[], context_keys=[], critical=True,
            )]])

        # standard — plan의 각 task를 순차 페이즈로 배치
        plan = data.get("plan")
        if not isinstance(plan, list) or not plan:
            return None
        phases: list[list[Task]] = []
        for t in plan:
            if not isinstance(t, dict) or "description" not in t:
                continue
            agent_name = t.get("agent", "general")
            if agent_name not in valid:
                logger.warning("route_invalid_agent", agent=agent_name)
                agent_name = "general"
            elif is_disabled(agent_name):
                # ADMIN에서 비활성화된 워커 → general 폴백 (백엔드 강제)
                logger.warning("route_disabled_agent", agent=agent_name, fallback="general")
                agent_name = "general"
            # 단일 task plan은 무조건 critical: true (v3 §7.5-④)
            critical = True if len(plan) == 1 else bool(t.get("critical", True))
            phases.append([Task(
                id=t.get("id", f"t{len(phases) + 1}"),
                agent=agent_name,
                description=t["description"],
                depends_on=[],
                context_keys=t.get("context_keys", []),
                critical=critical,
            )])
        return TaskGraph(mission=mission, phases=phases) if phases else None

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

        # mission_router 에이전트에게 분류 위임 — route JSON 반환.
        # model_override는 실행 에이전트에만 적용되고 라우터는 MODEL_MAP 고정 모델 사용.
        raw, _ = await self._client.run_agent(
            agent_name="mission_router",
            system_prompt=AGENT_REGISTRY["mission_router"].system_prompt,
            prompt=f"Mission: {mission}\n\nClassify and return ONLY the route JSON.",
            cwd=Path("."),
            max_turns=3,
        )

        json_str = _extract_json(raw) or raw.strip()
        try:
            data = json.loads(json_str)
        except json.JSONDecodeError as exc:
            logger.error("route_json_failed", error=str(exc), raw=raw[:500])
            return _fallback_graph(mission)
        if not isinstance(data, dict):
            logger.warning("route_root_not_dict", got_type=type(data).__name__)
            return _fallback_graph(mission)

        graph = self._graph_from_route(mission, data)
        if graph is None:
            logger.info("route_no_valid_plan_using_fallback", raw_preview=raw[:300])
            return _fallback_graph(mission)
        logger.info(
            "mission_parsed",
            phases=len(graph.phases),
            total_tasks=len(graph.all_tasks()),
            complexity=data.get("complexity"),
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
