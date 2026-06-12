"""AgentExecutor — claude-agent-sdk 기반 단일 에이전트 실행."""

from __future__ import annotations

import json
import re
import time
from collections.abc import Awaitable, Callable
from pathlib import Path

import structlog

from ..core import activity
from ..core.claude import ClaudeClient, RunOptions
from ..core.context import build_agent_prompt
from ..core.models import AgentResult, MissionContext, Task
from .base import AgentConfig

logger = structlog.get_logger()


def _extract_structured(content: str) -> dict | None:
    """응답 마지막 ```json 블록을 파싱해 구조화 출력을 반환한다."""
    matches = list(re.finditer(r"```json\s*\n(.*?)\n```", content, re.DOTALL))
    if not matches:
        return None
    try:
        return json.loads(matches[-1].group(1).strip())
    except json.JSONDecodeError:
        return None


class AgentExecutor:
    """단일 에이전트를 SDK로 실행한다. Claude Code CLI가 도구 루프를 내부 처리한다."""

    def __init__(self, client: ClaudeClient) -> None:
        self._client = client

    async def run(
        self,
        config: AgentConfig,
        task: Task,
        context: MissionContext,
        working_dir: Path,
        run_options: RunOptions | None = None,
        on_progress: Callable[[dict], Awaitable[None]] | None = None,
    ) -> AgentResult:
        # 글로벌 활성 레지스트리 — 입력 경로(웹/텔레그램/예약) 무관 UI 동기화용
        activity.agent_started(config.name)
        try:
            return await self._run_impl(
                config, task, context, working_dir, run_options, on_progress
            )
        finally:
            activity.agent_finished(config.name)

    async def _run_impl(
        self,
        config: AgentConfig,
        task: Task,
        context: MissionContext,
        working_dir: Path,
        run_options: RunOptions | None = None,
        on_progress: Callable[[dict], Awaitable[None]] | None = None,
    ) -> AgentResult:
        prompt = build_agent_prompt(task, context, working_dir)

        logger.info("agent_start", agent=config.name, task_id=task.id)
        t0 = time.monotonic()
        started_at = time.time()  # Phase 5: trace timeline용 wall-clock

        try:
            content, cost = await self._client.run_agent(
                agent_name=config.name,
                system_prompt=config.system_prompt,
                prompt=prompt,
                cwd=working_dir,
                max_turns=config.max_turns,
                run_options=run_options,
                on_progress=on_progress,
            )
        except Exception as exc:
            duration_ms = int((time.monotonic() - t0) * 1000)
            logger.error("agent_error", agent=config.name, task_id=task.id, error=str(exc))
            return AgentResult(
                task_id=task.id,
                agent=config.name,
                content=f"[오류] {exc}",
                success=False,
                cost=0.0,
                duration_ms=duration_ms,
                started_at=started_at,
            )

        structured = _extract_structured(content) if content else None

        # 오케스트레이터는 반드시 task_graph 를 반환해야 함 → 실패 시 1회 재시도
        if (
            config.is_orchestrator
            and (not structured or structured.get("output_type") != "task_graph")
        ):
            logger.warning(
                "orchestrator_missing_task_graph",
                agent=config.name,
                task_id=task.id,
                retrying=True,
            )
            retry_prompt = (
                prompt
                + "\n\nIMPORTANT: You MUST end your response with a ```json block "
                'containing exactly {"output_type": "task_graph", "phases": [...]}. '
                "Return ONLY the JSON block, no other text."
            )
            try:
                content2, cost2 = await self._client.run_agent(
                    agent_name=config.name,
                    system_prompt=config.system_prompt,
                    prompt=retry_prompt,
                    cwd=working_dir,
                    max_turns=config.max_turns,
                    run_options=run_options,
                )
                cost += cost2
                structured2 = _extract_structured(content2) if content2 else None
                if structured2 and structured2.get("output_type") == "task_graph":
                    content = content2
                    structured = structured2
                    logger.info("orchestrator_retry_succeeded", agent=config.name, task_id=task.id)
                else:
                    logger.error(
                        "orchestrator_retry_failed",
                        agent=config.name,
                        task_id=task.id,
                    )
            except Exception as exc2:
                logger.error("orchestrator_retry_error", agent=config.name, error=str(exc2))

        duration_ms = int((time.monotonic() - t0) * 1000)
        success = bool(content) and not content.startswith("[오류]")

        logger.info(
            "agent_done",
            agent=config.name,
            task_id=task.id,
            success=success,
            cost_usd=round(cost, 6),
            duration_ms=duration_ms,
            has_structured_output=structured is not None,
        )
        return AgentResult(
            task_id=task.id,
            agent=config.name,
            content=content or "(응답 없음)",
            success=success,
            cost=cost,
            duration_ms=duration_ms,
            structured_output=structured,
            started_at=started_at,
        )
