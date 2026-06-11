"""Phase 5 검증 스크립트 — 마이그레이션 3시나리오 + trace 저장/조회 round-trip.

시나리오 A: 완전 신규 DB → initialize + run_pending → v2/v3 컬럼 존재
시나리오 B: v1 스키마 DB (trace 컬럼 없음) → run_pending → v2/v3 적용 + backfill
시나리오 C: 결함 DDL DB (trace 컬럼이 CREATE TABLE에 이미 존재, schema_migrations 비어있음)
            → duplicate column 내성으로 v2 기록 + 인덱스/backfill + v3 적용
이후 save_mission(trace/span/parent/started_at) → get_mission_trace 검증.
"""
import asyncio
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "src"))

import aiosqlite

from maestro.core.storage import MissionStorage
from maestro.migrations.runner import run_pending

V1_DDL = """
CREATE TABLE missions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, started_at REAL NOT NULL, ended_at REAL,
    mission TEXT NOT NULL, model TEXT, effort TEXT,
    success INTEGER NOT NULL DEFAULT 0, total_cost REAL NOT NULL DEFAULT 0, summary TEXT
);
CREATE TABLE agent_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT, mission_id INTEGER NOT NULL REFERENCES missions(id),
    task_id TEXT NOT NULL, agent TEXT NOT NULL, success INTEGER NOT NULL DEFAULT 0,
    cost REAL NOT NULL DEFAULT 0, duration_ms INTEGER NOT NULL DEFAULT 0,
    content TEXT, artifacts TEXT
);
"""

BUGGY_DDL = """
CREATE TABLE missions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, started_at REAL NOT NULL, ended_at REAL,
    mission TEXT NOT NULL, model TEXT, effort TEXT,
    success INTEGER NOT NULL DEFAULT 0, total_cost REAL NOT NULL DEFAULT 0, summary TEXT,
    trace_id TEXT
);
CREATE TABLE agent_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT, mission_id INTEGER NOT NULL REFERENCES missions(id),
    task_id TEXT NOT NULL, agent TEXT NOT NULL, success INTEGER NOT NULL DEFAULT 0,
    cost REAL NOT NULL DEFAULT 0, duration_ms INTEGER NOT NULL DEFAULT 0,
    content TEXT, artifacts TEXT, trace_id TEXT, span_id TEXT, parent_task_id TEXT
);
"""


async def columns(db_path: Path, table: str) -> set[str]:
    async with aiosqlite.connect(str(db_path)) as db:
        cur = await db.execute(f"PRAGMA table_info({table})")
        return {r[1] for r in await cur.fetchall()}


async def applied_versions(db_path: Path) -> set[int]:
    async with aiosqlite.connect(str(db_path)) as db:
        cur = await db.execute("SELECT version FROM schema_migrations")
        return {r[0] for r in await cur.fetchall()}


REQUIRED_AR = {"trace_id", "span_id", "parent_task_id", "started_at"}


async def scenario_a(tmp: Path) -> None:
    db_path = tmp / "fresh.db"
    storage = MissionStorage(db_path)
    await storage.initialize()
    await storage.close()
    await run_pending(db_path)
    cols = await columns(db_path, "agent_results")
    assert REQUIRED_AR <= cols, f"A: 누락 컬럼 {REQUIRED_AR - cols}"
    assert "trace_id" in await columns(db_path, "missions"), "A: missions.trace_id 없음"
    assert {2, 3} <= await applied_versions(db_path), "A: 버전 기록 누락"
    print("  A (신규 DB): OK")


async def scenario_b(tmp: Path) -> None:
    db_path = tmp / "v1.db"
    async with aiosqlite.connect(str(db_path)) as db:
        await db.executescript(V1_DDL)
        await db.execute(
            "INSERT INTO missions (started_at, mission) VALUES (?, ?)",
            (time.time(), "legacy mission"),
        )
        await db.commit()
    await run_pending(db_path)
    cols = await columns(db_path, "agent_results")
    assert REQUIRED_AR <= cols, f"B: 누락 컬럼 {REQUIRED_AR - cols}"
    async with aiosqlite.connect(str(db_path)) as db:
        cur = await db.execute("SELECT trace_id FROM missions WHERE id = 1")
        row = await cur.fetchone()
    assert row[0] == "legacy_1", f"B: backfill 실패 (trace_id={row[0]})"
    print("  B (v1 DB + backfill): OK")


async def scenario_c(tmp: Path) -> None:
    db_path = tmp / "buggy.db"
    async with aiosqlite.connect(str(db_path)) as db:
        await db.executescript(BUGGY_DDL)
        await db.execute(
            "INSERT INTO missions (started_at, mission) VALUES (?, ?)",
            (time.time(), "ddl-created mission"),
        )
        await db.commit()
    applied = await run_pending(db_path)  # 이전 코드라면 duplicate column으로 raise
    assert {2, 3} <= set(applied), f"C: 적용 버전 {applied}"
    cols = await columns(db_path, "agent_results")
    assert "started_at" in cols, "C: v3 미적용"
    async with aiosqlite.connect(str(db_path)) as db:
        cur = await db.execute("SELECT trace_id FROM missions WHERE id = 1")
        row = await cur.fetchone()
        cur = await db.execute(
            "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_agent_results_trace'"
        )
        idx = await cur.fetchone()
    assert row[0] == "legacy_1", f"C: backfill 실패 (trace_id={row[0]})"
    assert idx is not None, "C: 인덱스 미생성"
    print("  C (결함 DDL DB 복구): OK")


async def scenario_trace_roundtrip(tmp: Path) -> None:
    db_path = tmp / "trace.db"
    storage = MissionStorage(db_path)
    await storage.initialize()
    await run_pending(db_path)
    # run_pending은 별도 연결을 쓰므로 storage 연결 재생성
    await storage.close()
    storage = MissionStorage(db_path)
    await storage.initialize()

    t0 = time.time()
    mid = await storage.save_mission(
        mission="trace test",
        started_at=t0,
        ended_at=t0 + 30,
        success=True,
        total_cost=0.12,
        summary="ok",
        results=[
            {
                "task_id": "orch_1", "agent": "dev_orch", "success": True,
                "cost": 0.05, "duration_ms": 10000, "content": "expanded",
                "artifacts": [], "trace_id": "tr_test", "span_id": "sp_a",
                "parent_task_id": None, "started_at": t0,
            },
            {
                "task_id": "orch_1__be_1", "agent": "backend", "success": True,
                "cost": 0.07, "duration_ms": 15000, "content": "done",
                "artifacts": [], "trace_id": "tr_test", "span_id": "sp_b",
                "parent_task_id": "orch_1", "started_at": t0 + 11,
            },
        ],
        trace_id="tr_test",
    )
    trace = await storage.get_mission_trace(mid)
    await storage.close()
    assert trace is not None, "trace 조회 실패"
    assert trace["trace_id"] == "tr_test"
    assert len(trace["spans"]) == 2
    child = trace["spans"][1]
    assert child["parent_task_id"] == "orch_1", f"parent 누락: {child}"
    assert child["started_at"] == t0 + 11, f"started_at 누락: {child}"
    print("  trace round-trip (save → get_mission_trace): OK")


async def main() -> None:
    with tempfile.TemporaryDirectory() as d:
        tmp = Path(d)
        await scenario_a(tmp)
        await scenario_b(tmp)
        await scenario_c(tmp)
        await scenario_trace_roundtrip(tmp)
    print("ALL PASS")


asyncio.run(main())
