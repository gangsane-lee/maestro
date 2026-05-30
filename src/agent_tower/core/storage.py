"""SQLite 기반 미션 로그 + 비용 기록 (aiosqlite)."""

from __future__ import annotations

import json
import time
from pathlib import Path

import aiosqlite
import structlog

logger = structlog.get_logger()

_DDL = """
CREATE TABLE IF NOT EXISTS missions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at  REAL    NOT NULL,
    ended_at    REAL,
    mission     TEXT    NOT NULL,
    success     INTEGER NOT NULL DEFAULT 0,
    total_cost  REAL    NOT NULL DEFAULT 0,
    summary     TEXT
);

CREATE TABLE IF NOT EXISTS agent_results (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    mission_id  INTEGER NOT NULL REFERENCES missions(id),
    task_id     TEXT    NOT NULL,
    agent       TEXT    NOT NULL,
    success     INTEGER NOT NULL DEFAULT 0,
    cost        REAL    NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    content     TEXT,
    artifacts   TEXT    -- JSON array
);
"""


class MissionStorage:
    def __init__(self, db_path: Path) -> None:
        self._db_path = db_path
        self._conn: aiosqlite.Connection | None = None

    async def initialize(self) -> None:
        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = await aiosqlite.connect(str(self._db_path))
        await self._conn.executescript(_DDL)
        await self._conn.commit()
        logger.info("storage_initialized", path=str(self._db_path))

    async def close(self) -> None:
        if self._conn:
            await self._conn.close()

    async def save_mission(
        self,
        mission: str,
        started_at: float,
        ended_at: float,
        success: bool,
        total_cost: float,
        summary: str,
        results: list[dict],
    ) -> int:
        assert self._conn
        cur = await self._conn.execute(
            "INSERT INTO missions (started_at, ended_at, mission, success, total_cost, summary) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (started_at, ended_at, mission, int(success), total_cost, summary),
        )
        mission_id = cur.lastrowid
        for r in results:
            await self._conn.execute(
                "INSERT INTO agent_results "
                "(mission_id, task_id, agent, success, cost, duration_ms, content, artifacts) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    mission_id,
                    r["task_id"],
                    r["agent"],
                    int(r["success"]),
                    r["cost"],
                    r["duration_ms"],
                    r["content"],
                    json.dumps(r.get("artifacts", [])),
                ),
            )
        await self._conn.commit()
        return mission_id  # type: ignore[return-value]

    async def recent_missions(self, limit: int = 10) -> list[dict]:
        assert self._conn
        async with self._conn.execute(
            "SELECT id, started_at, mission, success, total_cost "
            "FROM missions ORDER BY id DESC LIMIT ?",
            (limit,),
        ) as cur:
            rows = await cur.fetchall()
        return [
            {
                "id": r[0],
                "started_at": r[1],
                "mission": r[2],
                "success": bool(r[3]),
                "total_cost": r[4],
            }
            for r in rows
        ]

    async def total_cost(self) -> float:
        assert self._conn
        async with self._conn.execute("SELECT COALESCE(SUM(total_cost), 0) FROM missions") as cur:
            row = await cur.fetchone()
        return float(row[0]) if row else 0.0
