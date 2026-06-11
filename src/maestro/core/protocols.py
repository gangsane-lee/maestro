"""MAESTRO 코어 Protocol 정의.

이 모듈은 시스템의 최하위 계약을 정의한다. 다른 core 모듈은 이 파일만 의존할 수 있고,
이 파일은 어떤 다른 maestro 모듈도 import 하지 않는다 (순환 의존 차단).

Phase 1: 스켈레톤 정의만. 실제 사용은 Phase 2+에서 commander/scheduler가 채택.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Protocol, runtime_checkable


# ── Agent layer ──────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class AgentInput:
    """에이전트 실행 입력."""

    task_id: str
    agent_name: str
    description: str
    cwd: str
    context: dict[str, Any] = field(default_factory=dict)
    max_turns: int | None = None
    model_override: str | None = None
    permission_mode: str | None = None


@dataclass(frozen=True)
class AgentOutput:
    """에이전트 실행 결과."""

    task_id: str
    agent_name: str
    success: bool
    content: str
    cost_usd: float
    duration_ms: int
    artifacts: list[str] = field(default_factory=list)
    structured_output: dict[str, Any] | None = None


@runtime_checkable
class AgentProtocol(Protocol):
    """모든 에이전트 어댑터의 공통 인터페이스.

    Phase 1: 정의만. ClaudeAgent/MockAgent 어댑터는 Phase 2에서 구현.
    기존 agents/registry.py의 dataclass `Agent`는 metadata이며,
    이 protocol은 behavior — 둘은 ClaudeAgent 어댑터로 묶인다.
    """

    name: str
    domain: str

    async def run(self, agent_input: AgentInput) -> AgentOutput: ...


# ── Message Bus layer ────────────────────────────────────────────────────────


# Event 페이로드는 dict 그대로 — WebSocket JSON 직렬화와 1:1 매핑
Event = dict[str, Any]

# Subscriber handler 시그니처
EventHandler = Callable[[Event], Awaitable[None]]

# Unsubscribe 토큰 — 호출하면 구독 해제
Unsubscribe = Callable[[], None]


@runtime_checkable
class MessageBus(Protocol):
    """In-process publish/subscribe.

    Phase 1: 정의만. InProcessMessageBus 구현체는 core/bus.py에 있음.
    Phase 2에서 Commander가 직접 on_event 대신 bus.publish 사용.
    """

    async def publish(self, topic: str, event: Event) -> None: ...

    def subscribe(self, topic: str, handler: EventHandler) -> Unsubscribe: ...


# ── Telemetry layer ──────────────────────────────────────────────────────────


@runtime_checkable
class Span(Protocol):
    """관찰성 span — 한 단위 작업의 시작/종료/속성."""

    def set_attribute(self, key: str, value: Any) -> None: ...

    def end(self) -> None: ...
