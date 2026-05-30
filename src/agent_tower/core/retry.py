"""Retry with exponential backoff + Circuit Breaker."""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, TypeVar

import structlog

logger = structlog.get_logger()

T = TypeVar("T")


@dataclass
class RetryConfig:
    max_attempts: int = 3
    base_delay: float = 1.0       # 초
    backoff_factor: float = 2.0
    max_delay: float = 30.0


async def retry(
    fn: Callable[[], Awaitable[T]],
    config: RetryConfig | None = None,
    label: str = "op",
) -> T:
    """지수 백오프 재시도. 모든 시도 실패 시 마지막 예외를 raise."""
    cfg = config or RetryConfig()
    delay = cfg.base_delay

    for attempt in range(1, cfg.max_attempts + 1):
        try:
            return await fn()
        except Exception as exc:
            if attempt == cfg.max_attempts:
                logger.error("retry_exhausted", label=label, attempts=attempt, error=str(exc))
                raise
            wait = min(delay, cfg.max_delay)
            logger.warning(
                "retry_attempt",
                label=label,
                attempt=attempt,
                wait_sec=wait,
                error=str(exc),
            )
            await asyncio.sleep(wait)
            delay *= cfg.backoff_factor

    raise RuntimeError("unreachable")  # pragma: no cover


# ── Circuit Breaker ───────────────────────────────────────────────────────────

@dataclass
class CircuitBreaker:
    """
    3-state 서킷 브레이커: closed → open → half-open → closed.

    - closed:    정상 동작
    - open:      failure_threshold 연속 실패 후 차단
    - half-open: reset_timeout 초 후 1회 시도 허용
    """

    name: str
    failure_threshold: int = 3
    reset_timeout: float = 60.0

    _failure_count: int = field(default=0, init=False)
    _state: str = field(default="closed", init=False)  # closed | open | half-open
    _opened_at: float = field(default=0.0, init=False)

    def can_attempt(self) -> bool:
        if self._state == "closed":
            return True
        if self._state == "open":
            if time.monotonic() - self._opened_at >= self.reset_timeout:
                self._state = "half-open"
                logger.info("circuit_half_open", name=self.name)
                return True
            return False
        # half-open: 1회 허용
        return True

    def record_success(self) -> None:
        self._failure_count = 0
        if self._state != "closed":
            logger.info("circuit_closed", name=self.name)
        self._state = "closed"

    def record_failure(self) -> None:
        self._failure_count += 1
        if self._state == "half-open":
            self._state = "open"
            self._opened_at = time.monotonic()
            logger.warning("circuit_reopened", name=self.name)
            return
        if self._failure_count >= self.failure_threshold:
            self._state = "open"
            self._opened_at = time.monotonic()
            logger.warning(
                "circuit_opened",
                name=self.name,
                failures=self._failure_count,
            )

    @property
    def state(self) -> str:
        return self._state


class CircuitBreakerRegistry:
    """에이전트별 Circuit Breaker 관리."""

    def __init__(self) -> None:
        self._breakers: dict[str, CircuitBreaker] = {}

    def get(self, agent_name: str) -> CircuitBreaker:
        if agent_name not in self._breakers:
            self._breakers[agent_name] = CircuitBreaker(name=agent_name)
        return self._breakers[agent_name]

    async def call(
        self,
        agent_name: str,
        fn: Callable[[], Awaitable[T]],
        retry_config: RetryConfig | None = None,
    ) -> T:
        """CircuitBreaker + Retry를 함께 적용."""
        cb = self.get(agent_name)
        if not cb.can_attempt():
            raise RuntimeError(
                f"CircuitBreaker OPEN for agent '{agent_name}' "
                f"(재시도 대기 중, state={cb.state})"
            )
        try:
            result: T = await retry(fn, config=retry_config, label=agent_name)
            cb.record_success()
            return result
        except Exception:
            cb.record_failure()
            raise


# 전역 레지스트리
circuit_registry = CircuitBreakerRegistry()
