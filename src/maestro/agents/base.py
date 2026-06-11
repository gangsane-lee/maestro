"""BaseAgent 추상 클래스."""

from __future__ import annotations

from abc import ABC
from dataclasses import dataclass, field



@dataclass
class AgentConfig:
    """에이전트 설정 — registry.py에서 정의."""

    name: str
    description: str
    system_prompt: str
    tool_names: list[str] = field(default_factory=list)  # "file", "bash", "market"
    max_turns: int = 15
    max_tokens: int = 8192
    critical: bool = True
    is_orchestrator: bool = False           # True → TaskGraph JSON 반환 에이전트
    orchestrator_domain: str | None = None  # "general" | "dev" | "invest" | "wealth"


class BaseAgent(ABC):
    """모든 에이전트의 기본 클래스 (실제 실행은 AgentExecutor가 담당)."""

    def __init__(self, config: AgentConfig) -> None:
        self.config = config

    @property
    def name(self) -> str:
        return self.config.name

    def __repr__(self) -> str:
        return f"<Agent:{self.name}>"
