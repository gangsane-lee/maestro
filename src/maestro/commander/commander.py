"""Commander — TaskGraph 실행 엔진 (병렬/순차 + 오류 처리)."""

from __future__ import annotations

import asyncio
import dataclasses
import json
import time
from collections.abc import Awaitable, Callable
from pathlib import Path

import structlog

from ..agents.executor import AgentExecutor
from ..agents.registry import AGENT_REGISTRY
from ..core.claude import ClaudeClient, RunOptions
from ..core.models import AgentResult, MissionContext, MissionResult, Task, TaskGraph
from ..core.protocols import MessageBus
from ..core.retry import RetryConfig, circuit_registry
from ..core.telemetry import bind_context, get_context, new_span_id
from .context_bus import AUTO_CONTEXT_MAP, ORCHESTRATORS
from .dag import build_sub_phases
from .emitter import EventEmitter
from .parser import MissionParser, _extract_json
from .router import classify
from .save_report import save_report, summarize_mission

logger = structlog.get_logger()

_RETRY_CFG = RetryConfig(max_attempts=3, base_delay=1.0, backoff_factor=2.0, max_delay=30.0)

# Commander.run 시그니처 호환용 (외부 계약 §7.5) — Phase 4부터 값은 무시됨.
EventCallback = Callable[[dict], Awaitable[None]] | None

_REPLAN_SYSTEM = (
    "You are an adaptive mission replanner. "
    "Given task failures, adjust the remaining phases to recover. "
    "Output a valid JSON phases array in the same format as the original, "
    "or the word null if the mission cannot continue."
)


class Commander:
    """Tier 1 — 임무 분해 및 전체 실행 총괄."""

    def __init__(
        self,
        client: ClaudeClient,
        working_dir: Path,
        bus: MessageBus | None = None,
    ) -> None:
        self._client = client
        self._working_dir = working_dir
        self._bus = bus
        self._parser = MissionParser(client)
        self._executor = AgentExecutor(client)

    async def run(
        self,
        mission: str,
        on_event: EventCallback = None,
        run_options: RunOptions | None = None,
    ) -> MissionResult:
        started_at = time.time()
        logger.info("mission_start", mission=mission[:100])

        # Phase 4: Emitter는 bus 단일 경로. on_event는 시그니처 호환을 위해 받기만 하고 무시.
        emitter = EventEmitter(self._bus)
        del on_event  # legacy — 명시적으로 무시 (외부 호출자가 None/콜백 어느 쪽이든 통과)

        await emitter.emit_event({"type": "parsing", "mission": mission})

        # ── Fast-Path 라우팅 ─────────────────────────────────────────────
        route = classify(mission)
        logger.info("route_classified", path=route.path, model=route.model, reason=route.reason)

        if route.path == "fast":
            # 파서 생략: 단일 general 에이전트로 즉시 실행
            fast_task = Task(
                id="fast_1",
                agent="general",
                description=mission,
                depends_on=[],
                context_keys=[],
                critical=True,
            )
            graph = TaskGraph(
                mission=mission,
                phases=[[fast_task]],
            )
            # 사용자가 모델을 직접 골랐으면 존중, 아니면 Haiku.
            # permission_mode 등 나머지 옵션은 보존.
            if run_options is None:
                run_options = RunOptions(model_override=route.model)
            elif not run_options.model_override:
                run_options = dataclasses.replace(run_options, model_override=route.model)
        else:
            # 비-fast 경로: mission_router(haiku) 에이전트가 분류·계획을 담당한다.
            # 사용자 model_override는 실행 에이전트에만 적용되고, 라우터 분류는
            # 항상 haiku라 'Analyzing mission' 지연이 최소화된다.
            graph = await self._parser.parse(mission)
        context = MissionContext()
        all_results: list[AgentResult] = []
        overall_success = True
        risk_retry_used = False
        replan_used = False

        await emitter.emit_event({
            "type": "graph",
            "phases": len(graph.phases),
            "total_tasks": len(graph.all_tasks()),
            "tasks": [
                {"id": t.id, "agent": t.agent, "phase": pi}
                for pi, phase in enumerate(graph.phases)
                for t in phase
            ],
        })

        phases = list(graph.phases)  # mutable copy (adaptive replanning용)
        phase_idx = 0

        while phase_idx < len(phases):
            phase_tasks = phases[phase_idx]

            logger.info(
                "phase_start",
                phase=phase_idx + 1,
                total_phases=len(phases),
                tasks=[t.id for t in phase_tasks],
            )
            await emitter.emit_event({
                "type": "phase_start",
                "phase": phase_idx,
                "tasks": [t.id for t in phase_tasks],
            })

            phase_results = await self._run_phase(phase_tasks, context, emitter, run_options)
            all_results.extend(phase_results)

            # ── 0번: 오케스트레이터 TaskGraph 확장 ─────────────────────────────
            for result in phase_results:
                if (
                    result.success
                    and result.agent in ORCHESTRATORS
                    and result.structured_output
                    and result.structured_output.get("output_type") == "task_graph"
                ):
                    sub_phases = build_sub_phases(
                        result.structured_output.get("phases", []),
                        prefix=result.task_id,
                    )
                    if sub_phases:
                        insert_at = phase_idx + 1
                        phases = phases[:insert_at] + sub_phases + phases[insert_at:]
                        logger.info(
                            "orchestrator_expanded",
                            agent=result.agent,
                            added_phases=len(sub_phases),
                            added_tasks=sum(len(p) for p in sub_phases),
                        )
                        await emitter.emit_event({
                            "type": "graph_updated",
                            "agent": result.agent,
                            "added_phases": len(sub_phases),
                            "added_tasks": [
                                {"id": t.id, "agent": t.agent, "phase": insert_at + pi}
                                for pi, p in enumerate(sub_phases)
                                for t in p
                            ],
                        })

            # ── 1번: 완료된 결과를 다음 페이즈 tasks에 자동 주입 ──────────────
            remaining_tasks = [t for p in phases[phase_idx + 1:] for t in p]
            for result in phase_results:
                if result.success:
                    self._auto_inject_context(result, remaining_tasks)

            # ── 2번: risk_manager REJECTED → invest 파이프라인 재실행 ──────────
            repair_failed = False  # risk repair(critical) 페이즈 실패 추적
            risk_result = next(
                (r for r in phase_results if r.agent == "risk_manager" and r.success),
                None,
            )
            if (
                risk_result
                and risk_result.structured_output
                and risk_result.structured_output.get("decision") == "REJECTED"
                and not risk_retry_used
            ):
                risk_retry_used = True
                rejection_reason = risk_result.structured_output.get("reason", "기준 미달")
                logger.info("risk_rejected_retrying", reason=rejection_reason)
                await emitter.emit_event({
                    "type": "risk_retry",
                    "attempt": 1,
                    "reason": rejection_reason,
                })

                repair_phases = self._build_risk_repair_phases(
                    context, rejection_reason, phase_idx,
                    parent_task_id=risk_result.task_id,
                )
                for repair_tasks in repair_phases:
                    await emitter.emit_event({
                        "type": "phase_start",
                        "phase": phase_idx,
                        "tasks": [t.id for t in repair_tasks],
                    })
                    repair_results = await self._run_phase(
                        repair_tasks, context, emitter, run_options
                    )
                    all_results.extend(repair_results)
                    for r in repair_results:
                        if r.success:
                            self._auto_inject_context(r, remaining_tasks)
                    # repair 태스크는 전부 critical — 하나라도 실패하면 재실행 파이프라인 실패
                    if any(not r.success for r in repair_results if isinstance(r, AgentResult)):
                        repair_failed = True

            # ── critical 실패 처리 ─────────────────────────────────────────────
            phase_failed_critical = repair_failed or any(
                not r.success and next(
                    (t.critical for t in phase_tasks if t.id == r.task_id), False
                )
                for r in phase_results
                if isinstance(r, AgentResult)
            )

            if phase_failed_critical:
                # ── 4번: Adaptive Replanning ──────────────────────────────────
                remaining_phases = phases[phase_idx + 1:]
                if remaining_phases and not replan_used:
                    replan_used = True
                    failed_results = [r for r in phase_results if not r.success]
                    adjusted = await self._adaptive_replan(
                        mission, phase_idx, failed_results, remaining_phases
                    )
                    if adjusted:
                        logger.info("adaptive_replan_success", phase=phase_idx + 1)
                        await emitter.emit_event({
                            "type": "replanned",
                            "phase": phase_idx + 1,
                            "new_phases": len(adjusted),
                        })
                        phases = phases[: phase_idx + 1] + adjusted
                        phase_idx += 1
                        continue

                overall_success = False
                logger.error("phase_critical_failure", phase=phase_idx + 1)
                break

            phase_idx += 1

        # ── 최종 요약 ──────────────────────────────────────────────────────────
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

        await emitter.emit_event({
            "type": "mission_done",
            "success": overall_success,
            "total_cost": total_cost,
            "summary": summary,
        })

        try:
            report_path = await self._save_report(result)
            await emitter.emit_event({"type": "report_saved", "path": str(report_path)})
        except Exception as exc:
            logger.warning("report_save_failed", error=str(exc))

        logger.info(
            "mission_done",
            success=overall_success,
            tasks=len(all_results),
            cost_usd=round(total_cost, 4),
            duration_sec=round(result.duration_sec, 1),
        )
        return result

    # ── 헬퍼: 페이즈 실행 ──────────────────────────────────────────────────────

    async def _run_phase(
        self,
        phase_tasks: list[Task],
        context: MissionContext,
        emitter: EventEmitter,
        run_options: RunOptions | None,
    ) -> list[AgentResult]:
        phase_start = time.time()  # 예외 결과의 started_at 근사값 (통계/타임라인 누락 방지)
        raw_results = await asyncio.gather(
            *[self._run_task(t, context, emitter, run_options) for t in phase_tasks],
            return_exceptions=True,
        )
        results: list[AgentResult] = []
        for task, result in zip(phase_tasks, raw_results):
            if isinstance(result, BaseException):
                error_msg = str(result)
                logger.error("task_exception", task_id=task.id, error=error_msg)
                failed = AgentResult(
                    task_id=task.id, agent=task.agent,
                    content=error_msg, success=False,
                    trace_id=get_context().get("trace_id"),
                    span_id=new_span_id(),
                    parent_task_id=task.parent_task_id,
                    started_at=phase_start,
                )
                results.append(failed)
                context.add_failure(task.id, error_msg)
            else:
                results.append(result)
                context.add_result(task.id, result)
        return results

    async def _run_task(
        self,
        task: Task,
        context: MissionContext,
        emitter: EventEmitter,
        run_options: RunOptions | None = None,
    ) -> AgentResult:
        config = AGENT_REGISTRY.get(task.agent)
        if not config:
            raise ValueError(f"에이전트 '{task.agent}'가 registry에 없음")

        # Phase 3: span 발급 + trace_id 자동 부착.
        span_id = new_span_id()
        ctx_trace_id = get_context().get("trace_id")

        with bind_context(span_id=span_id, agent=task.agent, task_id=task.id):
            await emitter.emit_event({"type": "agent_start", "task_id": task.id, "agent": task.agent})

            async def _on_progress(event: dict) -> None:
                await emitter.emit_event({
                    "type": "agent_progress",
                    "task_id": task.id,
                    "agent": task.agent,
                    **event,
                })

            async def _attempt() -> AgentResult:
                return await self._executor.run(
                    config=config,
                    task=task,
                    context=context,
                    working_dir=self._working_dir,
                    run_options=run_options,
                    on_progress=_on_progress,
                )

            result = await circuit_registry.call(
                agent_name=task.agent,
                fn=_attempt,
                retry_config=_RETRY_CFG,
            )

            # AgentResult에 trace/span/parent 주입 (Phase 3·5) — DB에 저장될 때 사용.
            result = dataclasses.replace(
                result,
                trace_id=ctx_trace_id,
                span_id=span_id,
                parent_task_id=task.parent_task_id,
            )

            await emitter.emit_event({
                "type": "agent_done",
                "task_id": task.id,
                "agent": task.agent,
                "success": result.success,
                "cost": result.cost,
                "duration_ms": result.duration_ms,
                "content_preview": result.content[:300],
            })

            return result

    # ── 헬퍼: 컨텍스트 자동 주입 (1번) ────────────────────────────────────────

    def _auto_inject_context(
        self, completed: AgentResult, remaining_tasks: list[Task]
    ) -> None:
        """완료된 에이전트의 결과를 관련 후속 tasks의 context_keys에 자동 추가한다."""
        targets = AUTO_CONTEXT_MAP.get(completed.agent, [])
        for task in remaining_tasks:
            if task.agent in targets and completed.task_id not in task.context_keys:
                task.context_keys.append(completed.task_id)
                logger.debug(
                    "auto_context_injected",
                    from_agent=completed.agent,
                    to_task=task.id,
                    to_agent=task.agent,
                )

    # ── 헬퍼: risk_manager REJECT 재실행 (2번) ─────────────────────────────────

    def _build_risk_repair_phases(
        self,
        context: MissionContext,
        rejection_reason: str,
        base_phase_idx: int,
        parent_task_id: str | None = None,
    ) -> list[list[Task]]:
        """REJECT 피드백을 포함한 strategy → backtester → risk_manager 재실행 페이즈.

        Phase 5: 재실행 task들은 거부를 내린 risk_manager task를 parent로 가진다 —
        trace 트리에서 재시도 체인의 인과가 드러난다.
        """
        # 기존 context에서 strategy/backtester task 찾기
        strategy_task_id = next(
            (tid for tid, r in context.completed.items() if r.agent == "strategy"),
            None,
        )
        backtester_task_id = next(
            (tid for tid, r in context.completed.items() if r.agent == "backtester"),
            None,
        )

        retry_strategy = Task(
            id=f"strategy_retry_{base_phase_idx}",
            agent="strategy",
            description=(
                f"Previous strategy was rejected by risk_manager: {rejection_reason}\n"
                "Revise the strategy parameters or logic to meet the risk criteria:\n"
                "  - Sharpe Ratio >= 0.5\n"
                "  - Max Drawdown <= -20%\n"
                "  - Win Rate >= 40%\n"
                "  - Total Return > 0%\n"
                "Adjust entry/exit conditions, holding period, or position sizing."
            ),
            context_keys=[k for k in [strategy_task_id, backtester_task_id] if k],
            critical=True,
            parent_task_id=parent_task_id,
        )
        retry_backtester = Task(
            id=f"backtester_retry_{base_phase_idx}",
            agent="backtester",
            description="Re-run backtest with the revised strategy.",
            context_keys=[retry_strategy.id],
            critical=True,
            parent_task_id=parent_task_id,
        )
        retry_risk = Task(
            id=f"risk_manager_retry_{base_phase_idx}",
            agent="risk_manager",
            description="Re-evaluate the revised strategy against risk criteria.",
            context_keys=[retry_backtester.id],
            critical=True,
            parent_task_id=parent_task_id,
        )

        # 페이즈 1: strategy 재작성, 페이즈 2: backtest, 페이즈 3: risk check
        return [[retry_strategy], [retry_backtester], [retry_risk]]

    # ── 헬퍼: Adaptive Replanning (4번) ────────────────────────────────────────

    async def _adaptive_replan(
        self,
        mission: str,
        failed_phase_idx: int,
        failed_results: list[AgentResult],
        remaining_phases: list[list[Task]],
    ) -> list[list[Task]] | None:
        """실패 컨텍스트를 주고 Opus에게 남은 페이즈 재계획을 요청한다 (1회 한정)."""
        failures_text = "\n".join(
            f"- {r.agent} ({r.task_id}): {r.content[:300]}"
            for r in failed_results
        )
        remaining_text = json.dumps(
            [
                [
                    {
                        "id": t.id,
                        "agent": t.agent,
                        "description": t.description,
                        "critical": t.critical,
                    }
                    for t in phase
                ]
                for phase in remaining_phases
            ],
            ensure_ascii=False,
        )

        prompt = (
            f"Mission: {mission}\n\n"
            f"Phase {failed_phase_idx + 1} failed tasks:\n{failures_text}\n\n"
            f"Original remaining phases:\n{remaining_text}\n\n"
            "Return an adjusted phases JSON array to recover, or the word null to abort."
        )

        try:
            raw, _ = await self._client.run_agent(
                agent_name="commander",
                system_prompt=_REPLAN_SYSTEM,
                prompt=prompt,
                cwd=self._working_dir,
                max_turns=2,
            )
        except Exception as exc:
            logger.warning("adaptive_replan_failed", error=str(exc))
            return None

        if raw.strip().lower() == "null":
            return None

        json_str = _extract_json(raw)
        if not json_str:
            return None

        try:
            data = json.loads(json_str)
            # data가 phases 배열 또는 {"phases": [...]} 형태일 수 있음
            if isinstance(data, dict):
                data = data.get("phases", [])
            phases: list[list[Task]] = []
            for phase_data in data:
                phase = [
                    Task(
                        id=t["id"],
                        agent=t["agent"],
                        description=t["description"],
                        depends_on=t.get("depends_on", []),
                        context_keys=t.get("context_keys", []),
                        critical=t.get("critical", True),
                    )
                    for t in phase_data
                ]
                if phase:
                    phases.append(phase)
            return phases or None
        except Exception as exc:
            logger.warning("adaptive_replan_parse_failed", error=str(exc))
            return None

    # ── 헬퍼: 보고서 저장 / 요약 ───────────────────────────────────────────────
    # Phase 1: 구현은 save_report.py로 이주. 메서드는 위임 어댑터로 유지(외부 호환).

    async def _save_report(self, result: MissionResult) -> Path:
        return await save_report(self._working_dir, result)

    async def _summarize(self, mission: str, results: list[AgentResult]) -> str:
        return await summarize_mission(self._client, self._working_dir, mission, results)

