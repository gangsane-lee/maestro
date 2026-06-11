"""In-process MessageBus 구현.

WsEvent 13개 타입과 1:1 매핑되는 topic 상수를 노출하고, asyncio 기반 다중 구독자에게
이벤트를 fan-out 한다. Phase 2부터 Commander가 직접 emit 대신 이 bus 경유로 통신한다.

설계 노트:
- publish는 await — 모든 subscriber가 처리할 때까지 대기 (백프레셔 단순화).
- 핸들러 예외는 swallow + logger.error — 한 subscriber 장애가 다른 곳을 막지 않음.
- 토픽 상수는 외부 계약(WebSocket 이벤트)과 동일 문자열 — 이름 변경 금지.
"""

from __future__ import annotations

import asyncio
from collections import defaultdict

import structlog

from .protocols import Event, EventHandler, Unsubscribe

logger = structlog.get_logger()


# ── Topic 상수 (WsEvent 13개와 1:1) ──────────────────────────────────────────
# 외부 계약 — 절대 이름 변경 금지.

TOPIC_PARSING        = "parsing"
TOPIC_GRAPH          = "graph"
TOPIC_GRAPH_UPDATED  = "graph_updated"
TOPIC_PHASE_START    = "phase_start"
TOPIC_AGENT_START    = "agent_start"
TOPIC_AGENT_PROGRESS = "agent_progress"
TOPIC_AGENT_DONE     = "agent_done"
TOPIC_RISK_RETRY     = "risk_retry"
TOPIC_REPLANNED      = "replanned"
TOPIC_MISSION_DONE   = "mission_done"
TOPIC_REPORT_SAVED   = "report_saved"
TOPIC_ERROR          = "error"
TOPIC_CANCELLED      = "cancelled"

ALL_TOPICS: tuple[str, ...] = (
    TOPIC_PARSING, TOPIC_GRAPH, TOPIC_GRAPH_UPDATED, TOPIC_PHASE_START,
    TOPIC_AGENT_START, TOPIC_AGENT_PROGRESS, TOPIC_AGENT_DONE,
    TOPIC_RISK_RETRY, TOPIC_REPLANNED, TOPIC_MISSION_DONE,
    TOPIC_REPORT_SAVED, TOPIC_ERROR, TOPIC_CANCELLED,
)


class InProcessMessageBus:
    """단일 프로세스 내 다중 구독자 publish/subscribe."""

    def __init__(self) -> None:
        self._subscribers: dict[str, list[EventHandler]] = defaultdict(list)
        self._lock = asyncio.Lock()

    async def publish(self, topic: str, event: Event) -> None:
        async with self._lock:
            handlers = list(self._subscribers.get(topic, ()))
        if not handlers:
            return
        # 모든 핸들러 병렬 호출 — 한 핸들러 실패해도 다른 곳 영향 없음.
        results = await asyncio.gather(
            *(self._safe_call(h, topic, event) for h in handlers),
            return_exceptions=False,
        )
        del results  # explicit drop — gather 결과는 안에서 처리됨

    async def _safe_call(self, handler: EventHandler, topic: str, event: Event) -> None:
        try:
            await handler(event)
        except Exception as exc:
            logger.error(
                "bus_handler_failed",
                topic=topic,
                error=str(exc),
                error_type=type(exc).__name__,
                handler=getattr(handler, "__qualname__", repr(handler)),
            )

    def subscribe(self, topic: str, handler: EventHandler) -> Unsubscribe:
        self._subscribers[topic].append(handler)

        def _unsubscribe() -> None:
            try:
                self._subscribers[topic].remove(handler)
            except ValueError:
                pass

        return _unsubscribe

    def subscribe_all(self, handler: EventHandler) -> Unsubscribe:
        """13개 토픽 전부 구독 — WSForwarder 등에서 사용."""
        unsubs = [self.subscribe(t, handler) for t in ALL_TOPICS]

        def _unsubscribe_all() -> None:
            for u in unsubs:
                u()

        return _unsubscribe_all

    def subscriber_count(self, topic: str) -> int:
        return len(self._subscribers.get(topic, ()))


# 전역 기본 버스 — 단일 프로세스 환경에서 충분.
# Phase 2 이전까지는 commander가 사용하지 않으며, 외부 의존성만 가짐.
default_bus = InProcessMessageBus()


__all__ = [
    "InProcessMessageBus",
    "default_bus",
    "ALL_TOPICS",
    "TOPIC_PARSING", "TOPIC_GRAPH", "TOPIC_GRAPH_UPDATED", "TOPIC_PHASE_START",
    "TOPIC_AGENT_START", "TOPIC_AGENT_PROGRESS", "TOPIC_AGENT_DONE",
    "TOPIC_RISK_RETRY", "TOPIC_REPLANNED", "TOPIC_MISSION_DONE",
    "TOPIC_REPORT_SAVED", "TOPIC_ERROR", "TOPIC_CANCELLED",
]
