"""에이전트 비활성화 상태 — ADMIN 토글을 백엔드 라우팅에서 실제로 강제한다.

기존엔 프런트 localStorage('disabled_agents')만 있어 표시에만 영향을 주고
실제 미션 라우팅은 비활성 에이전트도 그대로 배정·실행했다. 이 모듈이 라우팅 차단의
단일 출처다 — parser._graph_from_route와 dag.build_sub_phases가 is_disabled()로
비활성 워커를 'general' 폴백으로 치환한다.

LOCKED(라우터·오케스트레이터 5종 + general + risk_manager)는 비활성화 불가 —
이들을 끄면 라우팅·폴백·리스크 게이트 자체가 무너진다.

영속: app_settings('disabled_agents', JSON list) — lifespan에서 load() 호출.
"""

from __future__ import annotations

import structlog

from ..agents.registry import AGENT_REGISTRY

logger = structlog.get_logger()

# is_orchestrator=True → mission_router + 오케스트레이터 4종. + general(fast/standard 폴백) + risk_manager(게이트).
LOCKED: frozenset[str] = frozenset(
    {n for n, c in AGENT_REGISTRY.items() if c.is_orchestrator} | {"general", "risk_manager"}
)

_disabled: set[str] = set()


def _sanitize(names) -> set[str]:
    """등록된 에이전트 & LOCKED 아님만 통과."""
    return {
        n for n in (names or [])
        if isinstance(n, str) and n in AGENT_REGISTRY and n not in LOCKED
    }


def load(names) -> None:
    """영속 비활성 목록 적용 (startup)."""
    global _disabled
    _disabled = _sanitize(names)
    if _disabled:
        logger.info("disabled_agents_loaded", count=len(_disabled), agents=sorted(_disabled))


def set_disabled(names) -> list[str]:
    """비활성 목록 전체 교체(LOCKED·미등록 자동 제외). 적용된 정렬 목록 반환(영속용)."""
    global _disabled
    _disabled = _sanitize(names)
    return sorted(_disabled)


def is_disabled(name: str) -> bool:
    return name in _disabled


def get_disabled() -> list[str]:
    return sorted(_disabled)


def get_state() -> dict:
    """프런트가 잠긴/비활성 에이전트를 알 수 있도록."""
    return {"disabled": sorted(_disabled), "locked": sorted(LOCKED)}


__all__ = ["load", "set_disabled", "is_disabled", "get_disabled", "get_state", "LOCKED"]
