"""TaskGraph 구성 유틸 — Commander의 단순 함수들을 SRP로 분리.

Phase 1: 외부 함수 `build_sub_phases`만 이주 (self 의존 없음, 안전한 추출).
Phase 2~ : `_adaptive_replan`/`_build_risk_repair_phases` 등도 단계적 이주.
"""

from __future__ import annotations

import structlog

from ..agents.registry import AGENT_REGISTRY
from ..core.agent_disable import is_disabled
from ..core.models import Task

logger = structlog.get_logger()


def build_sub_phases(phases_data: list, prefix: str) -> list[list[Task]]:
    """오케스트레이터가 반환한 task_graph JSON → Task 리스트 변환.

    유효하지 않은 agent 이름은 'general'로 폴백하고 경고 로그.
    각 task id에 prefix를 prepend해 sub-phase 간 충돌을 막는다.
    Phase 5: prefix(=오케스트레이터 task id)를 parent_task_id로 기록해
    trace 트리에서 확장 출처를 추적할 수 있게 한다.
    """
    valid_agents = set(AGENT_REGISTRY.keys())
    result: list[list[Task]] = []
    for phase_data in phases_data:
        phase: list[Task] = []
        for t in phase_data:
            agent = t.get("agent", "general")
            if agent not in valid_agents:
                logger.warning("sub_phase_invalid_agent", agent=agent, fallback="general")
                agent = "general"
            elif is_disabled(agent):
                # ADMIN에서 비활성화된 워커 → general 폴백 (오케스트레이터 확장에도 강제)
                logger.warning("sub_phase_disabled_agent", agent=agent, fallback="general")
                agent = "general"
            phase.append(Task(
                id=f"{prefix}__{t['id']}",
                agent=agent,
                description=t["description"],
                depends_on=[f"{prefix}__{d}" for d in t.get("depends_on", [])],
                context_keys=[f"{prefix}__{k}" for k in t.get("context_keys", [])],
                critical=t.get("critical", True),
                parent_task_id=prefix,
            ))
        if phase:
            result.append(phase)
    return result


__all__ = ["build_sub_phases"]
