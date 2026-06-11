"""Core data models for MAESTRO."""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any

import structlog

_log = structlog.get_logger()


@dataclass
class Task:
    """단일 에이전트 작업 단위."""

    id: str
    agent: str                    # agents/registry.py의 키
    description: str
    depends_on: list[str] = field(default_factory=list)   # 선행 task id
    context_keys: list[str] = field(default_factory=list) # 이전 결과 중 전달할 키
    critical: bool = True         # False → 실패해도 파이프라인 계속 진행
    # Phase 5: 이 task를 파생시킨 부모 task id.
    # 오케스트레이터 확장 sub-task → 오케스트레이터 task id,
    # risk repair task → 거부를 내린 risk_manager task id, 그 외 None.
    parent_task_id: str | None = None


@dataclass
class TaskGraph:
    """Commander가 생성하는 실행 계획 (DAG)."""

    mission: str
    # 각 내부 리스트 = 병렬 실행 / 외부 리스트 순서 = 순차 실행
    phases: list[list[Task]] = field(default_factory=list)

    def all_tasks(self) -> list[Task]:
        return [t for phase in self.phases for t in phase]


@dataclass
class AgentResult:
    """에이전트 1회 실행 결과."""

    task_id: str
    agent: str
    content: str
    success: bool
    cost: float = 0.0
    duration_ms: int = 0
    artifacts: list[str] = field(default_factory=list)  # 생성된 파일 경로
    structured_output: dict | None = None               # 에이전트가 출력한 JSON 블록
    # Phase 3: trace/span — 부모 미션의 trace_id와 이 task 실행의 span_id.
    trace_id: str | None = None
    span_id: str | None = None
    parent_task_id: str | None = None
    # Phase 5: 실행 시작 wall-clock (epoch sec) — trace timeline 렌더링용.
    started_at: float | None = None


@dataclass
class MissionResult:
    """Commander 전체 임무 실행 결과."""

    mission: str
    results: list[AgentResult] = field(default_factory=list)
    total_cost: float = 0.0
    summary: str = ""
    success: bool = True
    started_at: float = field(default_factory=time.time)
    ended_at: float = 0.0

    @property
    def duration_sec(self) -> float:
        return (self.ended_at or time.time()) - self.started_at

    def successful_results(self) -> list[AgentResult]:
        return [r for r in self.results if r.success]

    def failed_results(self) -> list[AgentResult]:
        return [r for r in self.results if not r.success]


@dataclass
class MissionContext:
    """에이전트 간 결과물 공유 저장소 (최소 컨텍스트 원칙)."""

    completed: dict[str, AgentResult] = field(default_factory=dict)
    failures: dict[str, str] = field(default_factory=dict)   # task_id → error msg

    def add_result(self, task_id: str, result: AgentResult) -> None:
        self.completed[task_id] = result

    def add_failure(self, task_id: str, error: str) -> None:
        self.failures[task_id] = error

    def get_context_for(self, task: Task) -> dict[str, Any]:
        """task.context_keys에 명시된 이전 결과만 반환."""
        ctx: dict[str, Any] = {}
        missing: list[str] = []
        for key in task.context_keys:
            if key in self.completed:
                result = self.completed[key]
                ctx[key] = {
                    "content": result.content,
                    "artifacts": result.artifacts,
                    "structured_output": result.structured_output,
                }
            else:
                missing.append(key)
        if missing:
            _log.warning(
                "missing_context_keys",
                task_id=task.id,
                missing=missing,
                available=list(self.completed.keys()),
            )
        return ctx
