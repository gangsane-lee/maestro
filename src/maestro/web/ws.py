"""WebSocket 연결 매니저."""

from __future__ import annotations

import asyncio
from collections import defaultdict

import structlog
from fastapi import WebSocket

logger = structlog.get_logger()

_CLEANUP_DELAY = 300  # 5분 후 리소스 정리 (늦은 재연결 허용)


class WebSocketManager:
    def __init__(self) -> None:
        self._connections: dict[str, set[WebSocket]] = defaultdict(set)
        self._locks: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)

    async def connect(self, ws: WebSocket, mission_id: str) -> None:
        await ws.accept()
        self._connections[mission_id].add(ws)

    def disconnect(self, ws: WebSocket, mission_id: str) -> None:
        self._connections[mission_id].discard(ws)
        if not self._connections[mission_id]:
            self._connections.pop(mission_id, None)

    async def broadcast(self, mission_id: str, event: dict) -> None:
        lock = self._locks[mission_id]
        async with lock:
            dead: list[WebSocket] = []
            for ws in list(self._connections.get(mission_id, [])):
                try:
                    await ws.send_json(event)
                except Exception:
                    dead.append(ws)
            for ws in dead:
                self.disconnect(ws, mission_id)
            if not self._connections.get(mission_id):
                self._locks.pop(mission_id, None)


manager = WebSocketManager()

# 미션 실행 중 이벤트를 수집하는 in-memory 큐 (WebSocket 연결 전 이벤트 보존)
_queues: dict[str, asyncio.Queue] = {}
_tasks: dict[str, asyncio.Task] = {}
_cleanup_timers: dict[str, asyncio.Task] = {}


def create_queue(mission_id: str) -> asyncio.Queue:
    q: asyncio.Queue = asyncio.Queue()
    _queues[mission_id] = q
    return q


def get_queue(mission_id: str) -> asyncio.Queue | None:
    return _queues.get(mission_id)


def register_task(mission_id: str, task: asyncio.Task) -> None:
    _tasks[mission_id] = task


def cancel_task(mission_id: str) -> bool:
    task = _tasks.get(mission_id)
    if task and not task.done():
        task.cancel()
        return True
    return False


def cleanup(mission_id: str) -> None:
    """미션 완료 후 일정 시간 뒤 리소스 정리 (늦은 WS 재연결 대응)."""
    if timer := _cleanup_timers.pop(mission_id, None):
        timer.cancel()

    async def _delayed() -> None:
        try:
            await asyncio.sleep(_CLEANUP_DELAY)
        except asyncio.CancelledError:
            return
        _queues.pop(mission_id, None)
        _tasks.pop(mission_id, None)
        _cleanup_timers.pop(mission_id, None)
        logger.debug("mission_resources_cleaned", mission_id=mission_id)

    try:
        loop = asyncio.get_event_loop()
        if loop.is_running():
            _cleanup_timers[mission_id] = loop.create_task(_delayed())
        else:
            # 이벤트 루프가 없으면 즉시 정리
            _queues.pop(mission_id, None)
            _tasks.pop(mission_id, None)
    except RuntimeError:
        _queues.pop(mission_id, None)
        _tasks.pop(mission_id, None)
