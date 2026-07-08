"""Commander 회귀 검증 (LLM 없이 MockClient).

검증 항목:
1. 표준 경로: parsing → graph → phase_start → agent_start → agent_done →
   graph_updated(오케스트레이터 확장) → mission_done → report_saved 이벤트 시퀀스
2. Phase 5: 확장 sub-task의 parent_task_id == 오케스트레이터 task id
3. Phase 3/5: 모든 결과에 trace_id/span_id/started_at 주입
4. Phase 4 버그 수정: fast path에서 permission_mode 보존
"""
import asyncio
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "src"))

from maestro.commander.commander import Commander
from maestro.commander.parser_cache import get_global_parser_cache
from maestro.core.bus import InProcessMessageBus
from maestro.core.claude import RunOptions
from maestro.core.telemetry import bind_context, new_trace_id

# mission_router가 반환하는 route 계약 (complex → dev_orch 위임)
ROUTE_JSON = (
    "Routing.\n```json\n"
    '{"output_type": "route", "complexity": "complex", "domain": "dev", '
    '"orchestrator": "dev_orch", "reason": "full-stack build"}'
    "\n```"
)

ORCH_OUTPUT = (
    "Plan ready.\n```json\n"
    '{"output_type": "task_graph", "phases": [[{"id": "be_1", "agent": "backend", "description": "Build API"}]]}'
    "\n```"
)


class MockClient:
    """ClaudeClient 인터페이스 흉내 — run_agent 호출 기록."""

    def __init__(self) -> None:
        self.total_cost = 0.0
        self.calls: list[dict] = []

    def model_for(self, agent_name: str) -> str:
        return "mock-model"

    async def run_agent(self, *, agent_name, system_prompt, prompt, cwd,
                        max_turns, run_options=None, on_progress=None):
        self.calls.append({
            "agent": agent_name,
            "system": system_prompt[:40],
            "run_options": run_options,
        })
        if "summarizer" in system_prompt:
            return "요약 완료", 0.0
        if agent_name == "mission_router":  # 분류 라우터 → route JSON
            return ROUTE_JSON, 0.0
        if agent_name == "dev_orch":
            return ORCH_OUTPUT, 0.01
        return f"[{agent_name}] done", 0.01


async def collect_events(bus, sink):
    async def handler(event):
        sink.append(event)
    bus.subscribe_all(handler)


async def test_standard_path(tmp: Path) -> None:
    client = MockClient()
    bus = InProcessMessageBus()
    events: list[dict] = []
    await collect_events(bus, events)

    commander = Commander(client, tmp, bus=bus)
    trace_id = new_trace_id()
    with bind_context(mission_id="m-test", trace_id=trace_id):
        result = await commander.run("Build complete app with backend")

    types = [e["type"] for e in events]
    for expected in ("parsing", "graph", "phase_start", "agent_start",
                     "agent_done", "graph_updated", "mission_done", "report_saved"):
        assert expected in types, f"이벤트 누락: {expected} / 실제: {types}"
    assert types.index("graph_updated") > types.index("agent_done"), "확장 순서 오류"

    assert result.success, "미션 실패"
    by_task = {r.task_id: r for r in result.results}
    # complex route → route_orch(dev_orch 위임) → route_orch__be_1(확장 sub-task)
    assert "route_orch" in by_task and "route_orch__be_1" in by_task, f"task 누락: {list(by_task)}"

    sub = by_task["route_orch__be_1"]
    assert sub.parent_task_id == "route_orch", f"parent_task_id 오류: {sub.parent_task_id}"
    assert by_task["route_orch"].parent_task_id is None

    for r in result.results:
        assert r.trace_id == trace_id, f"trace_id 미주입: {r.task_id}"
        assert r.span_id and r.span_id.startswith("sp_"), f"span_id 미주입: {r.task_id}"
        assert r.started_at is not None, f"started_at 미주입: {r.task_id}"
    print("  표준 경로 + 오케스트레이터 확장 + trace/parent 주입: OK")


async def test_fast_path_preserves_permission(tmp: Path) -> None:
    client = MockClient()
    commander = Commander(client, tmp, bus=None)
    opts = RunOptions(model_override=None, effort="balanced", permission_mode="acceptEdits")
    result = await commander.run("지금 몇시", run_options=opts)
    assert result.success

    agent_calls = [c for c in client.calls if c["agent"] == "general"]
    assert agent_calls, f"fast path 미작동: {[c['agent'] for c in client.calls]}"
    ro = agent_calls[0]["run_options"]
    assert ro is not None and ro.permission_mode == "acceptEdits", \
        f"permission_mode 소실: {ro}"
    # 전 에이전트 통일 모델 Opus 4.8 (classify() fast 경로 모델)
    assert ro.model_override == "claude-opus-4-8", f"fast 모델 오류: {ro.model_override}"
    print("  fast path permission_mode 보존: OK")


async def test_parser_cache_hit(tmp: Path) -> None:
    client = MockClient()
    commander = Commander(client, tmp, bus=None)
    mission = "Build a brand-new unique inventory system"  # 캐시 싱글톤과 충돌 없는 고유 텍스트
    with bind_context(trace_id=new_trace_id()):
        await commander.run(mission)
    parser_calls_before = sum(1 for c in client.calls if c["agent"] == "mission_router")
    with bind_context(trace_id=new_trace_id()):
        await commander.run(mission)
    parser_calls_after = sum(1 for c in client.calls if c["agent"] == "mission_router")
    assert parser_calls_before == parser_calls_after == 1, \
        f"캐시 미작동: before={parser_calls_before}, after={parser_calls_after}"
    print("  parser 캐시 hit (두 번째 호출 LLM 생략): OK")


async def main() -> None:
    with tempfile.TemporaryDirectory() as d:
        tmp = Path(d)
        await test_standard_path(tmp)
        await test_fast_path_preserves_permission(tmp)
        await test_parser_cache_hit(tmp)
    print("ALL PASS")


asyncio.run(main())
