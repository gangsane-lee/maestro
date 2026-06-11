"""EventEmitter — Bus 발행 단일 경로.

이벤트 dict에 `type` 키가 없으면 topic을 자동 주입 — Commander 호출부의 실수 방지.
bus가 None이면 무시 (CLI 등 bus 없는 호출 경로).
"""

from __future__ import annotations

from typing import Any

import structlog

from ..core.protocols import MessageBus

logger = structlog.get_logger()


class EventEmitter:
    """Bus 단일 publisher."""

    __slots__ = ("_bus",)

    def __init__(self, bus: MessageBus | None) -> None:
        self._bus = bus

    async def emit(self, topic: str, event: dict[str, Any]) -> None:
        # type 키 자동 보장 — Commander가 명시 안 해도 외부 계약 유지.
        if "type" not in event:
            event = {"type": topic, **event}

        if self._bus is None:
            return

        try:
            await self._bus.publish(topic, event)
        except Exception as exc:
            logger.error("emitter_publish_failed", topic=topic, error=str(exc))

    async def emit_event(self, event: dict[str, Any]) -> None:
        """event["type"]을 topic으로 추출해 publish — Commander가 dict 하나로 호출하는 경로."""
        topic = event.get("type", "")
        await self.emit(topic, event)


__all__ = ["EventEmitter"]
