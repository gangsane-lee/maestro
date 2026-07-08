"""MAESTRO CLI REPL — /mission 명령으로 AI 에이전트 오케스트레이션."""

from __future__ import annotations

import asyncio
import sys
import time
from pathlib import Path

import structlog

from .agents.executor import AgentExecutor
from .agents.registry import AGENT_REGISTRY
from .commander.commander import Commander
from .core import config
from .core.claude import ClaudeClient
from .core.models import Task, MissionContext
from .core.retry import RetryConfig, circuit_registry
from .core.storage import MissionStorage
from .core.telemetry import bind_context, new_trace_id
from .migrations.runner import run_pending

logger = structlog.get_logger()

_DIRECT_RETRY_CFG = RetryConfig(max_attempts=2, base_delay=1.0, backoff_factor=2.0, max_delay=10.0)

_HELP = """
MAESTRO Commands:
  /mission "<임무>"          Commander에 임무 위임 (전체 에이전트 오케스트레이션)
  /agent <name> "<task>"     단일 에이전트 직접 실행
  /agents                    10종 에이전트 목록 표시
  /history [n]               최근 n개 미션 히스토리 (기본 10)
  /cost                      누적 API 비용 조회
  /cd <path>                 작업 디렉토리 변경
  /workspace                 현재 작업 디렉토리 표시
  /help                      이 도움말
  /exit                      종료
"""


def _setup_logging(debug: bool = False) -> None:
    import logging
    level = logging.DEBUG if debug else logging.INFO
    logging.basicConfig(level=level, format="%(message)s", stream=sys.stdout)
    structlog.configure(
        processors=[
            structlog.stdlib.filter_by_level,
            structlog.stdlib.add_log_level,
            structlog.processors.TimeStamper(fmt="%H:%M:%S"),
            structlog.dev.ConsoleRenderer(),
        ],
        logger_factory=structlog.stdlib.LoggerFactory(),
        wrapper_class=structlog.stdlib.BoundLogger,
        cache_logger_on_first_use=True,
    )


class MAESTROREPL:
    def __init__(self, client: ClaudeClient, storage: MissionStorage, working_dir: Path) -> None:
        self._client = client
        self._storage = storage
        self._working_dir = working_dir

    async def run(self) -> None:
        print(f"\nMAESTRO  -  working directory: {self._working_dir}")
        print("Type /help for commands. Ctrl+C or /exit to quit.\n")

        while True:
            try:
                line = await asyncio.to_thread(self._prompt)
            except (EOFError, KeyboardInterrupt):
                print("\nGoodbye.")
                break

            line = line.strip()
            if not line:
                continue

            if line.lower() in ("/exit", "/quit", "exit", "quit"):
                print("Goodbye.")
                break

            try:
                await self._dispatch(line)
            except KeyboardInterrupt:
                print("\n(Interrupted)")
            except Exception as exc:
                print(f"Error: {exc}", file=sys.stderr)
                logger.debug("repl_error", exc_info=exc)

    @staticmethod
    def _prompt() -> str:
        return input("tower> ")

    async def _dispatch(self, line: str) -> None:
        if not line.startswith("/"):
            print("명령은 /로 시작해야 합니다. /help 참조\n")
            return

        parts = line.split(None, 2)
        cmd = parts[0].lower()

        handlers = {
            "/help":      self._cmd_help,
            "/agents":    self._cmd_agents,
            "/history":   self._cmd_history,
            "/cost":      self._cmd_cost,
            "/workspace": self._cmd_workspace,
            "/cd":        self._cmd_cd,
            "/mission":   self._cmd_mission,
            "/agent":     self._cmd_agent,
        }
        handler = handlers.get(cmd)
        if handler:
            await handler(line[len(cmd):].strip())
        else:
            print(f"알 수 없는 명령: {cmd}\n/help 로 명령 목록 확인\n")

    # ── 명령 핸들러 ───────────────────────────────────────────────────────────

    async def _cmd_help(self, _: str) -> None:
        print(_HELP)

    async def _cmd_agents(self, _: str) -> None:
        print("사용 가능한 에이전트 (10종):\n")
        for name, cfg in AGENT_REGISTRY.items():
            critical_hint = " [GATE]" if cfg.critical and name == "risk_manager" else ""
            print(f"  {name:<16} {cfg.description}{critical_hint}")
        print()

    async def _cmd_history(self, rest: str) -> None:
        n = int(rest.strip()) if rest.strip().isdigit() else 10
        missions = await self._storage.recent_missions(n)
        if not missions:
            print("미션 히스토리 없음\n")
            return
        print(f"최근 {len(missions)}개 미션:\n")
        for m in missions:
            status = "✅" if m["success"] else "❌"
            ts = time.strftime("%m/%d %H:%M", time.localtime(m["started_at"]))
            cost = f"${m['total_cost']:.4f}"
            print(f"  {status} [{ts}] {cost}  {m['mission'][:60]}")
        print()

    async def _cmd_cost(self, _: str) -> None:
        db_total = await self._storage.total_cost()
        session_total = self._client.total_cost
        print(
            f"세션 비용:  ${session_total:.4f}\n"
            f"누적 총비용: ${db_total:.4f}\n"
            f"{self._client.cost_summary()}\n"
        )

    async def _cmd_workspace(self, _: str) -> None:
        print(f"작업 디렉토리: {self._working_dir}\n")

    async def _cmd_cd(self, rest: str) -> None:
        if not rest:
            print(f"현재 디렉토리: {self._working_dir}\n")
            return
        target = Path(rest.strip()).expanduser()
        if not target.is_absolute():
            target = self._working_dir / target
        target = target.resolve()
        if not target.is_dir():
            print(f"디렉토리 없음: {target}\n")
            return
        self._working_dir = target
        print(f"작업 디렉토리 변경: {self._working_dir}\n")

    async def _cmd_mission(self, rest: str) -> None:
        mission = rest.strip().strip('"').strip("'")
        if not mission:
            print("사용법: /mission \"임무 내용\"\n")
            return

        commander = Commander(self._client, self._working_dir)
        print(f"\n Commander 임무 시작: {mission}\n")
        t0 = time.monotonic()

        # 웹 경로(mission_runner)와 동일하게 CLI 미션에도 trace_id 부여.
        trace_id = new_trace_id()
        with bind_context(trace_id=trace_id):
            result = await commander.run(mission)

        elapsed = time.monotonic() - t0
        status = "✅ 완료" if result.success else "❌ 실패"

        print(f"\n{'─'*60}")
        print(f"  {status}  |  소요: {elapsed:.1f}s  |  비용: ${result.total_cost:.4f}")
        print(f"{'─'*60}")
        print(f"\n{result.summary}\n")

        if result.failed_results():
            print("실패한 작업:")
            for r in result.failed_results():
                print(f"  ❌ [{r.agent}] {r.task_id}: {r.content[:100]}")
            print()

        # DB 저장
        await self._storage.save_mission(
            mission=mission,
            started_at=result.started_at,
            ended_at=result.ended_at,
            success=result.success,
            total_cost=result.total_cost,
            summary=result.summary,
            results=[
                {
                    "task_id": r.task_id,
                    "agent": r.agent,
                    "success": r.success,
                    "cost": r.cost,
                    "duration_ms": r.duration_ms,
                    "content": r.content,
                    "artifacts": r.artifacts,
                    "trace_id": r.trace_id,
                    "span_id": r.span_id,
                    "parent_task_id": r.parent_task_id,
                    "started_at": r.started_at,
                }
                for r in result.results
            ],
            trace_id=trace_id,
        )

    async def _cmd_agent(self, rest: str) -> None:
        # /agent <name> "<task>"
        parts = rest.strip().split(None, 1)
        if len(parts) < 2:
            print("사용법: /agent <name> \"<task>\"\n")
            return

        agent_name = parts[0].lower()
        task_desc = parts[1].strip().strip('"').strip("'")

        if agent_name not in AGENT_REGISTRY:
            print(f"에이전트 '{agent_name}' 없음. /agents로 목록 확인\n")
            return

        executor = AgentExecutor(self._client)
        config = AGENT_REGISTRY[agent_name]
        task = Task(id="direct_1", agent=agent_name, description=task_desc)
        context = MissionContext()

        print(f"\n [{agent_name}] 실행 중...\n")
        t0 = time.monotonic()

        async def _attempt():
            return await executor.run(config, task, context, self._working_dir)

        result = await circuit_registry.call(
            agent_name=agent_name,
            fn=_attempt,
            retry_config=_DIRECT_RETRY_CFG,
        )
        elapsed = time.monotonic() - t0

        status = "✅" if result.success else "❌"
        print(f"\n{status} [{agent_name}]  ({elapsed:.1f}s, ${result.cost:.4f})\n")
        print(result.content)
        print()


# ── 진입점 ────────────────────────────────────────────────────────────────────

async def _main(debug: bool = False, workspace: str | None = None) -> None:
    # 마스터 설정(config/master.env) 로드 — DB·LLM API 등 모든 연결 정보의 단일 소스
    config.load()

    _setup_logging(debug)

    working_dir = (Path(workspace).resolve() if workspace
                   else config.workspace_dir(default=Path.cwd()))
    working_dir.mkdir(parents=True, exist_ok=True)

    data_dir = config.data_dir(default=working_dir / "data")
    data_dir.mkdir(parents=True, exist_ok=True)
    db_path = config.db_path(data_dir)

    client = ClaudeClient()
    storage = MissionStorage(db_path)
    try:
        await storage.initialize()
        # 웹과 동일하게 CLI도 스키마 마이그레이션 적용 — v2(trace)/v3(timing) 컬럼 보장.
        await run_pending(db_path)
    except Exception as exc:
        print(f"[경고] 미션 히스토리 저장 불가: {exc}", file=sys.stderr)

    repl = MAESTROREPL(client, storage, working_dir)
    try:
        await repl.run()
    finally:
        await storage.close()


def run() -> None:
    """Poetry script 진입점."""
    import argparse

    parser = argparse.ArgumentParser(
        description="MAESTRO - Multi-Agent Execution, Synthesis & Task Routing Orchestrator",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "Examples:\n"
            "  maestro\n"
            "  maestro --workspace C:\\projects\\myapp\n"
            "  maestro --debug\n"
        ),
    )
    parser.add_argument("--debug", action="store_true", help="Debug 로깅 활성화")
    parser.add_argument("--workspace", "-w", type=str, default=None, help="작업 디렉토리")
    args = parser.parse_args()

    try:
        asyncio.run(_main(debug=args.debug, workspace=args.workspace))
    except KeyboardInterrupt:
        print("\nShutdown.")
        sys.exit(0)


if __name__ == "__main__":
    run()
