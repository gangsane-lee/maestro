"""WSForwarder — bus 이벤트를 미션별 asyncio.Queue로 전달.

`_send_loop`가 그 큐를 polling해 `ws.send_json`. 이전엔 Commander가 직접 queue.put을
호출하던 것이 이제 Bus subscriber 경로로 분리됨 — Commander와 WS 송신 책임 단절.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any

import structlog

logger = structlog.get_logger()


EventHandler = Callable[[dict[str, Any]], Awaitable[None]]


def make_ws_forwarder(queue: "asyncio.Queue[dict[str, Any]]") -> EventHandler:
    """주어진 큐에 이벤트를 그대로 넣는 subscriber.

    asyncio.Queue는 unbounded라 `put` 자체는 즉시 성공 — 호출자는 사실상 fire-and-forget.
    """

    async def _forward(event: dict[str, Any]) -> None:
        try:
            await queue.put(event)
        except Exception as exc:
            # 큐가 닫혔거나 cancel 등 비정상 — 한 미션에 1번 보이는 게 정상.
            logger.warning(
                "ws_forwarder_drop",
                event_type=event.get("type"),
                error=str(exc),
            )

    return _forward


__all__ = ["make_ws_forwarder", "EventHandler"]
