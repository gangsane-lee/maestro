"""Telemetry — trace_id/span_id 컨텍스트 + structlog 통합.

`bind_context(...)` context manager로 현재 task에 mission_id/trace_id/agent 같은
필드를 ContextVar에 묶어두면, 그 안에서 호출된 모든 structlog 로그가 자동으로
해당 필드를 포함한다. asyncio-safe (contextvars).

Phase 1: 인프라만. Phase 2~3에서 MissionRunner/scheduler가 적극 사용.
"""

from __future__ import annotations

import uuid
from contextlib import contextmanager
from contextvars import ContextVar, Token
from typing import Any, Iterator

import structlog

# 컨텍스트 저장소 — async task별로 격리됨.
_ctx: ContextVar[dict[str, Any]] = ContextVar("maestro_telemetry_ctx", default={})


def new_trace_id() -> str:
    """미션당 1개씩 발급. mission_id와는 별도 — 향후 분산 추적 대비."""
    return f"tr_{uuid.uuid4().hex[:16]}"


def new_span_id() -> str:
    """task/agent 호출 1회당 1개씩."""
    return f"sp_{uuid.uuid4().hex[:12]}"


def get_context() -> dict[str, Any]:
    """현재 컨텍스트 스냅샷 (읽기)."""
    return dict(_ctx.get())


@contextmanager
def bind_context(**kwargs: Any) -> Iterator[None]:
    """현재 async 작업에 텔레메트리 필드를 누적 바인딩.

    사용 예::

        with bind_context(mission_id=mid, trace_id=tid):
            logger.info("mission_start")   # mission_id/trace_id 자동 부착
            with bind_context(agent="frontend", span_id=new_span_id()):
                logger.info("agent_start")  # mission_id+trace_id+agent+span_id
    """
    current = _ctx.get()
    merged = {**current, **kwargs}
    token: Token = _ctx.set(merged)
    try:
        yield
    finally:
        _ctx.reset(token)


def _merge_telemetry(logger, method_name, event_dict):
    """structlog processor — 현재 컨텍스트의 필드를 모든 로그 줄에 자동 부착."""
    ctx = _ctx.get()
    if ctx:
        # 이미 같은 키가 event_dict에 있으면 그것을 우선(명시 우선).
        for k, v in ctx.items():
            event_dict.setdefault(k, v)
    return event_dict


def configure_structlog() -> None:
    """structlog에 텔레메트리 프로세서 추가. 백엔드 진입점에서 한 번 호출.

    기존 structlog 설정이 있으면 그대로 두고 _merge_telemetry만 prepend.
    """
    existing = structlog.get_config()
    processors = list(existing.get("processors", []))
    if _merge_telemetry not in processors:
        # 가장 앞에 두어 다른 프로세서가 컨텍스트 필드를 보도록 함.
        processors.insert(0, _merge_telemetry)
    structlog.configure(
        processors=processors,
        wrapper_class=existing.get("wrapper_class"),
        context_class=existing.get("context_class"),
        logger_factory=existing.get("logger_factory"),
        cache_logger_on_first_use=existing.get("cache_logger_on_first_use", True),
    )


__all__ = [
    "bind_context",
    "new_trace_id",
    "new_span_id",
    "get_context",
    "configure_structlog",
]
