"""v5 검증 — 스케줄 CRUD·next_run 계산·프로젝트 메모리·OTLP payload."""
import asyncio
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "src"))

from maestro.core.otel_export import build_otlp_payload
from maestro.core.storage import MissionStorage
from maestro.migrations.runner import run_pending
from maestro.web.scheduler import compute_next_run


def test_next_run() -> None:
    base = datetime(2026, 6, 11, 7, 0).timestamp()  # 목요일 07:00
    daily = compute_next_run("daily", {"time": "08:00"}, after=base)
    assert datetime.fromtimestamp(daily).hour == 8 and datetime.fromtimestamp(daily).day == 11
    daily_past = compute_next_run("daily", {"time": "06:00"}, after=base)
    assert datetime.fromtimestamp(daily_past).day == 12  # 이미 지난 시각 → 내일
    weekly = compute_next_run("weekly", {"dow": 0, "time": "09:00"}, after=base)  # 월요일
    assert datetime.fromtimestamp(weekly).weekday() == 0
    interval = compute_next_run("interval", {"minutes": 30}, after=base)
    assert abs(interval - (base + 1800)) < 1
    assert compute_next_run("daily", {"time": "bad"}, after=base) is None
    print("  compute_next_run (daily/weekly/interval/invalid): OK")


async def test_schedule_crud(tmp: Path) -> None:
    db = tmp / "s.db"
    s = MissionStorage(db)
    await s.initialize()
    await run_pending(db)
    await s.close()
    s = MissionStorage(db)
    await s.initialize()

    sid = await s.create_schedule(
        name="아침 브리핑", mission="시장 브리핑해줘", schedule_type="daily",
        schedule_value={"time": "08:00"}, next_run_at=time.time() - 10,
        notify_telegram=True,
    )
    due = await s.due_schedules(time.time())
    assert len(due) == 1 and due[0]["name"] == "아침 브리핑", due
    assert due[0]["schedule_value"] == {"time": "08:00"}

    await s.update_schedule(sid, {"enabled": False, "last_run_at": time.time()})
    assert await s.due_schedules(time.time()) == []
    got = await s.get_schedule(sid)
    assert got and got["enabled"] is False

    await s.delete_schedule(sid)
    assert await s.get_schedule(sid) is None
    print("  schedule CRUD + due 필터: OK")

    # 프로젝트 메모리 — working_dir 저장 + 성공 미션 요약 회수
    mid = await s.insert_mission_draft(
        "백테스트 해줘", time.time(), None, "balanced", "tr_x",
        source="web", working_dir="C:/proj/alpha",
    )
    await s.complete_mission(mid, time.time(), True, 0.1, "RSI 전략 백테스트 완료, Sharpe 0.8", [])
    mem = await s.get_project_memory("C:/proj/alpha", limit=3)
    assert len(mem) == 1 and "Sharpe" in mem[0]["summary"], mem
    assert await s.get_project_memory("C:/proj/other") == []
    await s.close()
    print("  project memory round-trip: OK")


def test_otlp() -> None:
    payload = build_otlp_payload(
        mission="테스트 미션", trace_id="tr_0123456789abcdef",
        started_at=1000.0, ended_at=1030.0, success=True,
        results=[{
            "task_id": "t1", "agent": "backend", "success": True, "cost": 0.05,
            "duration_ms": 5000, "span_id": "sp_aabbccddeeff",
            "parent_task_id": None, "started_at": 1001.0,
        }],
    )
    assert payload is not None
    spans = payload["resourceSpans"][0]["scopeSpans"][0]["spans"]
    assert len(spans) == 2
    assert len(spans[0]["traceId"]) == 32 and len(spans[0]["spanId"]) == 16
    assert spans[1]["parentSpanId"] == spans[0]["spanId"]
    assert build_otlp_payload("m", "legacy_5", 0, 1, True, []) is None  # legacy trace는 스킵
    print("  OTLP payload (32/16 hex, parent 연결, legacy 스킵): OK")


async def main() -> None:
    test_next_run()
    test_otlp()
    with tempfile.TemporaryDirectory() as d:
        await test_schedule_crud(Path(d))
    print("ALL PASS")


asyncio.run(main())
