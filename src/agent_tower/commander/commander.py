"""Commander — TaskGraph 실행 엔진 (병렬/순차 + 오류 처리)."""

from __future__ import annotations

import asyncio
import time
from pathlib import Path

import structlog

from ..agents.executor import AgentExecutor
from ..agents.registry import AGENT_REGISTRY
from ..core.claude import ClaudeClient
from ..core.context import summarize_result
from ..core.models import AgentResult, MissionContext, MissionResult, Task, TaskGraph
from ..core.retry import RetryConfig, circuit_registry
from .parser import MissionParser

logger = structlog.get_logger()

_RETRY_CFG = RetryConfig(max_attempts=3, base_delay=1.0, backoff_factor=2.0, max_delay=30.0)

_SUMMARIZE_SYSTEM = (
    "You are a mission results summarizer. "
    "Given the results of multiple AI agents, write a concise executive summary in Korean. "
    "Include: what was accomplished, key outputs/files created, any failures, next steps."
)


class Commander:
    """Tier 1 — 임무 분해 및 전체 실행 총괄."""

    def __init__(self, client: ClaudeClient, working_dir: Path) -> None:
        self._client = client
        self._working_dir = working_dir
        self._parser = MissionParser(client)
        self._executor = AgentExecutor(client)

    async def run(self, mission: str) -> MissionResult:
        started_at = time.time()
        logger.info("mission_start", mission=mission[:100])

        # 1. 임무 파싱 (opus-4-7 + extended thinking)
        graph: TaskGraph = await self._parser.parse(mission)
        context = MissionContext()
        all_results: list[AgentResult] = []
        overall_success = True

        # 2. 페이즈별 순차 실행, 페이즈 내 병렬 실행
        for phase_idx, phase_tasks in enumerate(graph.phases):
            logger.info(
                "phase_start",
                phase=phase_idx + 1,
                total_phases=len(graph.phases),
                tasks=[t.id for t in phase_tasks],
            )

            results = await asyncio.gather(
                *[self._run_task(t, context) for t in phase_tasks],
                return_exceptions=True,
            )

            phase_failed_critical = False
            for task, result in zip(phase_tasks, results):
                if isinstance(result, BaseException):
                    error_msg = str(result)
                    logger.error("task_exception", task_id=task.id, error=error_msg)
                    failed_result = AgentResult(
                        task_id=task.id,
                        agent=task.agent,
                        content=error_msg,
                        success=False,
                    )
                    all_results.append(failed_result)
                    context.add_failure(task.id, error_msg)
                    if task.critical:
                        phase_failed_critical = True
                else:
                    all_results.append(result)
                    context.add_result(task.id, result)

            if phase_failed_critical:
                overall_success = False
                logger.error("phase_critical_failure", phase=phase_idx + 1)
                break

        # 3. 최종 요약
        summary = await self._summarize(mission, all_results)
        ended_at = time.time()
        total_cost = sum(r.cost for r in all_results)

        result = MissionResult(
            mission=mission,
            results=all_results,
            total_cost=total_cost,
            summary=summary,
            success=overall_success,
            started_at=started_at,
            ended_at=ended_at,
        )

        logger.info(
            "mission_done",
            success=overall_success,
            tasks=len(all_results),
            cost_usd=round(total_cost, 4),
            duration_sec=round(result.duration_sec, 1),
        )
        return result

    async def _run_task(self, task: Task, context: MissionContext) -> AgentResult:
        config = AGENT_REGISTRY.get(task.agent)
        if not config:
            raise ValueError(f"에이전트 '{task.agent}'가 registry에 없음")

        async def _attempt() -> AgentResult:
            return await self._executor.run(
                config=config,
                task=task,
                context=context,
                working_dir=self._working_dir,
            )

        return await circuit_registry.call(
            agent_name=task.agent,
            fn=_attempt,
            retry_config=_RETRY_CFG,
        )

    async def _summarize(self, mission: str, results: list[AgentResult]) -> str:
        success_count = sum(1 for r in results if r.success)
        fail_count = len(results) - success_count

        # 결과 요약 (너무 길면 잘라냄)
        results_text = "\n\n".join(
            f"[{r.agent} / {r.task_id}] {'✅' if r.success else '❌'}\n"
            + summarize_result(r.content, max_chars=800)
            for r in results
        )

        prompt = (
            f"Mission: {mission}\n\n"
            f"Results ({success_count} succeeded, {fail_count} failed):\n\n"
            f"{results_text}"
        )

        try:
            response = await self._client.create(
                agent_name="dev_orch",   # sonnet으로 요약
                system=_SUMMARIZE_SYSTEM,
                messages=[{"role": "user", "content": prompt}],
                max_tokens=2048,
            )
            return self._client.extract_text(response)
        except Exception as exc:
            logger.warning("summarize_failed", error=str(exc))
            return f"임무 완료. {success_count}개 성공, {fail_count}개 실패."
