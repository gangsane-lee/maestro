"""에이전트 목록 + 단일 에이전트 직접 실행 + 에이전트별 세부 설정 오버라이드."""

from __future__ import annotations

import json
from pathlib import Path

import structlog
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from ...agents.executor import AgentExecutor
from ...agents.registry import AGENT_REGISTRY
from ...core import agent_disable, agent_settings
from ...core.claude import MODEL_MAP, ClaudeClient
from ...core.models import MissionContext, Task
from ...core.storage import MissionStorage
from ..schemas import AgentRunRequest, AgentRunResponse, AgentSchema
from ._utils import resolve_working_dir

logger = structlog.get_logger()
router = APIRouter(prefix="/api/agents", tags=["agents"])

_OVERRIDES_KEY = "agent_overrides"
_DISABLED_KEY = "disabled_agents"
_client: ClaudeClient | None = None
_default_workspace: Path = Path.cwd()
_storage: MissionStorage | None = None


def init(client: ClaudeClient, workspace: Path, storage: MissionStorage | None = None) -> None:
    global _client, _default_workspace, _storage
    _client = client
    _default_workspace = workspace
    _storage = storage


@router.get("", response_model=list[AgentSchema])
async def list_agents() -> list[AgentSchema]:
    result = []
    for name, cfg in AGENT_REGISTRY.items():
        role = ("router" if name == "mission_router"
                else "orchestrator" if cfg.is_orchestrator
                else "worker")
        result.append(AgentSchema(
            name=name,
            description=cfg.description,
            model=MODEL_MAP.get(name, "claude-sonnet-4-6"),
            tool_names=cfg.tool_names,
            max_turns=cfg.max_turns,
            critical=cfg.critical,
            domain=cfg.domain,
            is_orchestrator=cfg.is_orchestrator,
            role=role,
        ))
    return result


class AgentOverride(BaseModel):
    model: str | None = None       # ""/None → 역할별 기본 모델
    max_turns: int | None = None   # 0/None → 기본 턴 수


@router.get("/overrides")
async def get_overrides() -> dict:
    """에이전트별 오버라이드(모델·max_turns) 현재값 + 기본값(역할별)."""
    defaults = {
        name: {"model": agent_settings._DEFAULT_MODEL.get(name, "claude-sonnet-4-6"),
               "max_turns": agent_settings._DEFAULT_TURNS.get(name, cfg.max_turns)}
        for name, cfg in AGENT_REGISTRY.items()
    }
    return {"overrides": agent_settings.get_overrides(), "defaults": defaults}


@router.put("/overrides/{name}")
async def put_override(name: str, req: AgentOverride) -> dict:
    """한 에이전트의 모델·max_turns 오버라이드 설정/해제 (빈값=해제). DB 영속."""
    if name not in AGENT_REGISTRY:
        raise HTTPException(status_code=404, detail=f"에이전트 '{name}' 없음")
    overrides = agent_settings.set_one(name, model=req.model, max_turns=req.max_turns)
    persisted = True
    if _storage is not None:
        try:
            await _storage.set_setting(_OVERRIDES_KEY, json.dumps(overrides, ensure_ascii=False))
        except Exception as exc:
            persisted = False
            logger.warning("agent_override_persist_failed", name=name, error=str(exc)[:200])
    return {"ok": True, "name": name, "overrides": overrides, "persisted": persisted}


class DisabledAgents(BaseModel):
    disabled: list[str]


@router.get("/disabled")
async def get_disabled() -> dict:
    """비활성 에이전트 목록 + 잠긴(비활성 불가) 에이전트 목록 — ADMIN 동기화용."""
    return agent_disable.get_state()


@router.put("/disabled")
async def put_disabled(req: DisabledAgents) -> dict:
    """비활성 에이전트 목록 전체 교체(LOCKED·미등록 자동 제외). DB 영속 + 라우팅 즉시 강제."""
    applied = agent_disable.set_disabled(req.disabled)
    persisted = True
    if _storage is not None:
        try:
            await _storage.set_setting(_DISABLED_KEY, json.dumps(applied, ensure_ascii=False))
        except Exception as exc:
            persisted = False
            logger.warning("disabled_agents_persist_failed", error=str(exc)[:200])
    return {"ok": True, "disabled": applied, "locked": sorted(agent_disable.LOCKED), "persisted": persisted}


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
