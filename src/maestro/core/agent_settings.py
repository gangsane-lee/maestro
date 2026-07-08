"""에이전트별 세부 설정 오버라이드 (모델·max_turns).

설계: 별도 로직 분기 없이 기존 공유 상태(MODEL_MAP, AGENT_REGISTRY[name].max_turns)를
오버라이드로 갱신한다 → model_for()·executor가 자동으로 반영. 기본값은 import 시점에
스냅샷해 두고, apply() 시 항상 [기본값 복원 → 오버라이드 적용] 순으로 처리(누적 방지).

오버라이드는 app_settings('agent_overrides', JSON)에 영속 — lifespan에서 load() 호출.
형식: { "<agent_name>": {"model"?: str, "max_turns"?: int}, ... }
model=""(빈문자)·None 이면 모델 오버라이드 해제(역할별 기본).
"""

from __future__ import annotations

import structlog

from ..agents.registry import AGENT_REGISTRY
from .claude import MODEL_MAP

logger = structlog.get_logger()

# import 시점 기본값 스냅샷
_DEFAULT_MODEL: dict[str, str] = dict(MODEL_MAP)
_DEFAULT_TURNS: dict[str, int] = {n: c.max_turns for n, c in AGENT_REGISTRY.items()}

_overrides: dict[str, dict] = {}


def _apply() -> None:
    """기본값으로 되돌린 뒤 현재 오버라이드를 공유 상태에 반영."""
    # 모델 기본 복원
    MODEL_MAP.clear()
    MODEL_MAP.update(_DEFAULT_MODEL)
    # max_turns 기본 복원
    for name, cfg in AGENT_REGISTRY.items():
        if name in _DEFAULT_TURNS:
            cfg.max_turns = _DEFAULT_TURNS[name]
    # 오버라이드 적용
    for name, ov in _overrides.items():
        model = ov.get("model")
        if model:
            MODEL_MAP[name] = model
        turns = ov.get("max_turns")
        if turns and name in AGENT_REGISTRY:
            try:
                AGENT_REGISTRY[name].max_turns = max(1, int(turns))
            except (TypeError, ValueError):
                pass


def load(overrides: dict | None) -> None:
    """영속 오버라이드를 적용 (startup)."""
    global _overrides
    _overrides = {k: v for k, v in (overrides or {}).items() if isinstance(v, dict)}
    _apply()
    if _overrides:
        logger.info("agent_overrides_loaded", count=len(_overrides))


def get_overrides() -> dict[str, dict]:
    return {k: dict(v) for k, v in _overrides.items()}


def set_one(name: str, model: str | None = None, max_turns: int | None = None) -> dict[str, dict]:
    """한 에이전트의 오버라이드 갱신. model/max_turns가 빈값이면 해당 항목 해제.
    둘 다 비면 해당 에이전트 오버라이드 제거. 갱신된 전체 오버라이드 dict 반환(영속용)."""
    cur = dict(_overrides.get(name, {}))
    if model:
        cur["model"] = model
    else:
        cur.pop("model", None)
    if max_turns and int(max_turns) > 0:
        cur["max_turns"] = int(max_turns)
    else:
        cur.pop("max_turns", None)
    if cur:
        _overrides[name] = cur
    else:
        _overrides.pop(name, None)
    _apply()
    return get_overrides()


__all__ = ["load", "get_overrides", "set_one"]
