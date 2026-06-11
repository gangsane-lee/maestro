"""LRU + TTL 캐시 — 같은 mission text + model 조합의 TaskGraph 재사용.

asyncio-safe (asyncio.Lock으로 보호). 캐시된 객체는 `copy.deepcopy`로 격리해
caller가 mutate해도 다음 히트가 오염되지 않는다.

Phase 4 도입. parser.MissionParser._cache로 사용.
"""

from __future__ import annotations

import asyncio
import copy
import time
from collections import OrderedDict
from typing import Generic, TypeVar

import structlog

from ..core.models import TaskGraph

logger = structlog.get_logger()


_K = TypeVar("_K")
_V = TypeVar("_V")


class _LRUCache(Generic[_K, _V]):
    """간단한 LRU + TTL (per-entry)."""

    __slots__ = ("_max_size", "_ttl", "_store", "_lock")

    def __init__(self, max_size: int, ttl_seconds: float) -> None:
        self._max_size = max_size
        self._ttl = ttl_seconds
        self._store: OrderedDict[_K, tuple[float, _V]] = OrderedDict()
        self._lock = asyncio.Lock()

    async def get(self, key: _K) -> _V | None:
        async with self._lock:
            entry = self._store.get(key)
            if entry is None:
                return None
            stored_at, value = entry
            if time.time() - stored_at > self._ttl:
                # 만료 — 제거하고 미스 반환
                self._store.pop(key, None)
                return None
            # LRU 갱신
            self._store.move_to_end(key)
            return value

    async def put(self, key: _K, value: _V) -> None:
        async with self._lock:
            self._store[key] = (time.time(), value)
            self._store.move_to_end(key)
            while len(self._store) > self._max_size:
                self._store.popitem(last=False)

    async def size(self) -> int:
        async with self._lock:
            return len(self._store)


class LRUParserCache:
    """MissionParser.parse 결과를 (mission, model) 키로 캐싱."""

    def __init__(self, max_size: int = 64, ttl_seconds: float = 1800.0) -> None:
        self._cache: _LRUCache[tuple[str, str], TaskGraph] = _LRUCache(max_size, ttl_seconds)

    @staticmethod
    def _key(mission: str, model_override: str | None) -> tuple[str, str]:
        return (mission, model_override or "__default__")

    async def get(self, mission: str, model_override: str | None) -> TaskGraph | None:
        hit = await self._cache.get(self._key(mission, model_override))
        if hit is None:
            return None
        # caller 격리 — 캐시 안 객체를 deepcopy로 보호.
        return copy.deepcopy(hit)

    async def put(self, mission: str, model_override: str | None, graph: TaskGraph) -> None:
        # 저장 시점에도 deepcopy — caller가 이후 mutate해도 캐시 오염 방지.
        await self._cache.put(self._key(mission, model_override), copy.deepcopy(graph))

    async def size(self) -> int:
        return await self._cache.size()


# ── 모듈 수준 싱글톤 ────────────────────────────────────────────────────────
# MissionParser는 미션마다 새로 생성되므로(routes에서 Commander가 매번 new),
# 캐시는 모듈 수준에서 공유되어야 미션 간에 의미가 있다.

_global_cache: LRUParserCache | None = None


def get_global_parser_cache() -> LRUParserCache:
    global _global_cache
    if _global_cache is None:
        _global_cache = LRUParserCache(max_size=64, ttl_seconds=1800.0)
    return _global_cache


__all__ = ["LRUParserCache", "get_global_parser_cache"]
