"""Context Bus — 에이전트 간 자동 컨텍스트 전달 규칙.

Phase 2부터 `src/maestro/data/context_routes.json`을 1차 소스로 사용.
JSON 누락·파싱 실패 시 하드코드 기본값(`_FALLBACK_MAP`)으로 폴백 — 시스템 무중단.

새 에이전트의 컨텍스트 라우팅을 추가하려면 JSON만 수정 — commander 코드는 변경 불필요.
"""

from __future__ import annotations

import json
from pathlib import Path

import structlog

logger = structlog.get_logger()


# 하드코드 폴백 — JSON 파일 없을 때 사용. 기본 동작 보존.
_FALLBACK_MAP: dict[str, list[str]] = {
    # DEV domain
    "backend":      ["frontend", "tester", "code_reviewer"],
    "frontend":     ["tester", "code_reviewer"],
    "database":     ["backend", "tester"],
    "dev_orch":     ["backend", "frontend", "database", "tester", "code_reviewer"],
    # INVEST domain
    "market_data":  ["strategy", "backtester"],
    "strategy":     ["backtester", "risk_manager"],
    "backtester":   ["risk_manager", "reporter"],
    "risk_manager": ["reporter"],
    "invest_orch":  ["market_data", "strategy", "backtester", "risk_manager", "reporter"],
}


_ROUTES_JSON = Path(__file__).resolve().parents[1] / "data" / "context_routes.json"


def _load_routes_from_json() -> dict[str, list[str]] | None:
    """JSON 파일에서 라우팅 dict 로드. 실패 시 None 반환."""
    if not _ROUTES_JSON.is_file():
        return None
    try:
        raw = _ROUTES_JSON.read_text("utf-8")
        data = json.loads(raw)
        if not isinstance(data, dict):
            logger.warning("context_routes_not_dict", path=str(_ROUTES_JSON))
            return None
        # _comment 등 메타 키 필터 + 타입 검증
        cleaned: dict[str, list[str]] = {}
        for k, v in data.items():
            if k.startswith("_"):
                continue
            if not isinstance(v, list) or not all(isinstance(x, str) for x in v):
                logger.warning("context_routes_invalid_value", key=k)
                continue
            cleaned[k] = v
        return cleaned
    except Exception as exc:
        logger.warning(
            "context_routes_load_failed",
            path=str(_ROUTES_JSON),
            error=str(exc),
        )
        return None


# 우선순위: JSON 데이터 > 하드코드 폴백.
_loaded = _load_routes_from_json()
AUTO_CONTEXT_MAP: dict[str, list[str]] = _loaded if _loaded is not None else _FALLBACK_MAP

if _loaded is not None:
    logger.info("context_routes_loaded", source="json", entries=len(_loaded))
else:
    logger.info("context_routes_loaded", source="fallback", entries=len(_FALLBACK_MAP))


# 도메인 분류용 보조 상수 — commander가 risk-gate 처리 시 사용.
INVEST_AGENTS: frozenset[str] = frozenset(
    {"market_data", "strategy", "backtester", "risk_manager", "reporter"}
)
# 카테고리 대표 4종 — 결과의 task_graph를 commander가 sub-phase로 확장
ORCHESTRATORS: frozenset[str] = frozenset(
    {"general_orch", "dev_orch", "invest_orch", "wealth_orch"}
)


def downstream_agents(source_agent: str) -> list[str]:
    """주어진 source agent의 완료 결과가 자동 전달돼야 하는 후속 agent 목록."""
    return AUTO_CONTEXT_MAP.get(source_agent, [])


__all__ = [
    "AUTO_CONTEXT_MAP",
    "INVEST_AGENTS",
    "ORCHESTRATORS",
    "downstream_agents",
]
