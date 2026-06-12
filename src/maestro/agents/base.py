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
    # tool_names는 UI 표시용 메타데이터 — 실제 도구는 Claude Code CLI 내장(Bash/Read/Write 등),
    # 실행 통제는 permission_mode로만 이루어진다 (core/claude.py 참고).
    tool_names: list[str] = field(default_factory=list)  # "file", "bash", "market"
    max_turns: int = 15
    critical: bool = True
    domain: str = "general"                 # "general" | "dev" | "invest" | "wealth" (UI 분류)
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
