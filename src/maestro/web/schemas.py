"""Pydantic 요청/응답 스키마."""

from __future__ import annotations

from pydantic import BaseModel


class MissionRequest(BaseModel):
    mission: str
    working_dir: str | None = None
    model_override: str | None = None  # "claude-opus-4-7-20251001" 등
    effort: str = "balanced"           # "balanced" | "thorough" | "max" | "xhigh" | "ultracode"
    allow_all: bool = False            # True → bypassPermissions, False → acceptEdits
    exec_mode: str = "auto_edit"       # "auto" | "auto_edit" | "plan" | "ask"
    context_mission_ids: list[int] | None = None  # 탭의 이전 미션 DB ID 목록
    source: str = "web"                # "web" | "telegram" | "cli" | "schedule" — 입력 경로 (히스토리 표시용)


class AgentRunRequest(BaseModel):
    task: str
    working_dir: str | None = None


class AgentResultSchema(BaseModel):
    task_id: str
    agent: str
    content: str
    success: bool
    cost: float
    duration_ms: int
    artifacts: list[str]


class MissionStartResponse(BaseModel):
    mission_id: str
    status: str = "running"
    db_id: int | None = None


class MissionSummarySchema(BaseModel):
    id: int
    started_at: float
    mission: str
    success: bool
    total_cost: float
    source: str = "web"


class MissionDetailSchema(BaseModel):
    id: int
    started_at: float
    ended_at: float | None
    mission: str
    success: bool
    total_cost: float
    summary: str | None
    source: str = "web"
    results: list[AgentResultSchema]


class TraceSpanSchema(BaseModel):
    """Phase 5: task 1회 실행 = span 1개."""
    task_id: str
    agent: str
    success: bool
    cost: float
    duration_ms: int
    span_id: str | None = None
    parent_task_id: str | None = None
    started_at: float | None = None  # epoch sec — v3 이전 row는 None


class MissionTraceSchema(BaseModel):
    """Phase 5: GET /api/missions/{id}/trace 응답."""
    id: int
    trace_id: str | None
    started_at: float
    ended_at: float | None
    mission: str
    success: bool
    spans: list[TraceSpanSchema]


class AgentSchema(BaseModel):
    name: str
    description: str
    model: str
    tool_names: list[str]
    max_turns: int
    critical: bool
    domain: str
    is_orchestrator: bool = False
    role: str = "worker"  # "router" | "orchestrator" | "worker" (계층 시각화용)


class DailyStatsSchema(BaseModel):
    date: str
    total_cost: float
    mission_count: int


class StatsSchema(BaseModel):
    total_cost: float
    total_missions: int
    success_rate: float
    daily: list[DailyStatsSchema]
    # 에이전트별 7일 실행 수·비용 — {agent: {"count": int, "cost": float}} (additive)
    agent_stats: dict[str, dict] = {}


class AgentRunResponse(BaseModel):
    agent: str
    task: str
    content: str
    success: bool
    cost: float
    duration_ms: int
