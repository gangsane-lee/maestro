"""에이전트 목록 + 단일 에이전트 직접 실행."""

from __future__ import annotations

from pathlib import Path

import structlog
from fastapi import APIRouter, HTTPException

from ...agents.executor import AgentExecutor
from ...agents.registry import AGENT_REGISTRY
from ...core.claude import MODEL_MAP, ClaudeClient
from ...core.models import MissionContext, Task
from ..schemas import AgentRunRequest, AgentRunResponse, AgentSchema
from ._utils import resolve_working_dir

logger = structlog.get_logger()

router = APIRouter(prefix="/api/agents", tags=["agents"])

_client: ClaudeClient | None = None
_default_workspace: Path = Path.cwd()

_DEV_AGENTS = {"general", "frontend", "backend", "database", "devops", "tester", "code_reviewer", "docs_writer", "dev_orch"}
_INVEST_AGENTS = {"market_data", "strategy", "backtester", "risk_manager", "reporter", "invest_orch"}


def init(client: ClaudeClient, workspace: Path) -> None:
    global _client, _default_workspace
    _client = client
    _default_workspace = workspace


@router.get("", response_model=list[AgentSchema])
async def list_agents() -> list[AgentSchema]:
    result = []
    for name, cfg in AGENT_REGISTRY.items():
        domain = "dev" if name in _DEV_AGENTS else "invest"
        result.append(AgentSchema(
            name=name,
            description=cfg.description,
            model=MODEL_MAP.get(name, "claude-sonnet-4-6"),
            tool_names=cfg.tool_names,
            max_turns=cfg.max_turns,
            critical=cfg.critical,
            domain=domain,
        ))
    return result


@router.post("/{name}/run", response_model=AgentRunResponse)
async def run_agent(name: str, req: AgentRunRequest) -> AgentRunResponse:
    if not _client:
        raise HTTPException(status_code=503, detail="클라이언트 미초기화")
    if name not in AGENT_REGISTRY:
        raise HTTPException(status_code=404, detail=f"에이전트 '{name}' 없음")

    config = AGENT_REGISTRY[name]
    task = Task(id="direct_1", agent=name, description=req.task)
    context = MissionContext()
    working_dir = resolve_working_dir(req.working_dir, _default_workspace)

    executor = AgentExecutor(_client)
    result = await executor.run(config, task, context, working_dir)

    return AgentRunResponse(
        agent=name,
        task=req.task,
        content=result.content,
        success=result.success,
        cost=result.cost,
        duration_ms=result.duration_ms,
    )
