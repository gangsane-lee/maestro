"""SQLite 기반 미션 로그 + 비용 기록 (aiosqlite)."""

from __future__ import annotations

import json
import time
from datetime import datetime, timezone
from pathlib import Path

import aiosqlite
import structlog

logger = structlog.get_logger()


def _safe_json(raw: str | None) -> list:
    if not raw:
        return []
    try:
        return json.loads(raw)
    except (json.JSONDecodeError, ValueError):
        return []


def _safe_json_obj(raw: str | None) -> dict:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except (json.JSONDecodeError, ValueError):
        return {}

# 주의: 이 DDL은 v1 기준 스키마만 정의한다.
# v2(trace_id/span_id/parent_task_id)·v3(started_at) 컬럼은 migrations/vN_*.sql이 추가한다.
# 여기에 새 컬럼을 넣으면 신규 DB에서 ALTER TABLE 마이그레이션이 duplicate column으로
# 충돌하므로 절대 추가하지 말 것 — initialize() 직후 run_pending()이 항상 따라온다.
_DDL = """
CREATE TABLE IF NOT EXISTS missions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at  REAL    NOT NULL,
    ended_at    REAL,
    mission     TEXT    NOT NULL,
    model       TEXT,
    effort      TEXT,
    success     INTEGER NOT NULL DEFAULT 0,
    total_cost  REAL    NOT NULL DEFAULT 0,
    summary     TEXT
);

CREATE TABLE IF NOT EXISTS agent_results (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    mission_id     INTEGER NOT NULL REFERENCES missions(id),
    task_id        TEXT    NOT NULL,
    agent          TEXT    NOT NULL,
    success        INTEGER NOT NULL DEFAULT 0,
    cost           REAL    NOT NULL DEFAULT 0,
    duration_ms    INTEGER NOT NULL DEFAULT 0,
    content        TEXT,
    artifacts      TEXT    -- JSON array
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
        # 기존 DB 마이그레이션: model, effort 컬럼 추가
        for col_def in ["model TEXT", "effort TEXT"]:
            try:
                await self._conn.execute(f"ALTER TABLE missions ADD COLUMN {col_def}")
                await self._conn.commit()
            except Exception:
                pass  # 이미 존재하면 무시
        logger.info("storage_initialized", path=str(self._db_path))

    async def close(self) -> None:
        if self._conn:
            await self._conn.close()

    async def insert_mission_draft(
        self,
        mission: str,
        started_at: float,
        model: str | None,
        effort: str,
        trace_id: str | None = None,
        source: str = "web",
        working_dir: str | None = None,
    ) -> int:
        """미션 시작 시점에 즉시 DB에 draft 레코드를 삽입하고 id를 반환한다."""
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        cur = await self._conn.execute(
            "INSERT INTO missions "
            "(started_at, mission, model, effort, success, total_cost, trace_id, source, working_dir) "
            "VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?)",
            (started_at, mission, model, effort, trace_id, source, working_dir),
        )
        await self._conn.commit()
        if cur.lastrowid is None:
            raise RuntimeError("미션 draft 삽입 실패 (lastrowid=None)")
        return cur.lastrowid

    async def complete_mission(
        self,
        db_id: int,
        ended_at: float,
        success: bool,
        total_cost: float,
        summary: str,
        results: list[dict],
    ) -> None:
        """draft 레코드를 완료/취소/오류 정보로 UPDATE한다."""
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        await self._conn.execute(
            "UPDATE missions SET ended_at=?, success=?, total_cost=?, summary=? WHERE id=?",
            (ended_at, int(success), total_cost, summary, db_id),
        )
        if results:
            await self._insert_agent_results(db_id, results)
        await self._conn.commit()

    async def save_mission(
        self,
        mission: str,
        started_at: float,
        ended_at: float,
        success: bool,
        total_cost: float,
        summary: str,
        results: list[dict],
        trace_id: str | None = None,
        source: str = "cli",
    ) -> int:
        """기존 호환용 단일 INSERT (draft 없이 직접 저장 — CLI 경로)."""
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        cur = await self._conn.execute(
            "INSERT INTO missions "
            "(started_at, ended_at, mission, success, total_cost, summary, trace_id, source) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (started_at, ended_at, mission, int(success), total_cost, summary, trace_id, source),
        )
        mission_id = cur.lastrowid
        if mission_id is None:
            raise RuntimeError("미션 레코드 삽입 실패 (lastrowid=None)")
        if results:
            await self._insert_agent_results(mission_id, results)
        await self._conn.commit()
        return mission_id

    async def _insert_agent_results(self, mission_id: int, results: list[dict]) -> None:
        """agent_results INSERT 공통 경로 (v2 trace 3컬럼 + v3 started_at 포함, 12컬럼)."""
        assert self._conn
        rows = [
            (
                mission_id,
                r["task_id"],
                r["agent"],
                int(r["success"]),
                r["cost"],
                r["duration_ms"],
                r["content"],
                json.dumps(r.get("artifacts", [])),
                r.get("trace_id"),
                r.get("span_id"),
                r.get("parent_task_id"),
                r.get("started_at"),
            )
            for r in results
        ]
        await self._conn.executemany(
            "INSERT INTO agent_results "
            "(mission_id, task_id, agent, success, cost, duration_ms, content, artifacts, "
            " trace_id, span_id, parent_task_id, started_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            rows,
        )

    async def recent_missions(self, limit: int = 10, offset: int = 0) -> list[dict]:
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        async with self._conn.execute(
            "SELECT id, started_at, mission, success, total_cost, source "
            "FROM missions ORDER BY id DESC LIMIT ? OFFSET ?",
            (limit, offset),
        ) as cur:
            rows = await cur.fetchall()
        return [
            {
                "id": r[0],
                "started_at": r[1],
                "mission": r[2],
                "success": bool(r[3]),
                "total_cost": r[4],
                "source": r[5] or "web",
            }
            for r in rows
        ]

    async def get_mission(self, mission_id: int) -> dict | None:
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        async with self._conn.execute(
            """SELECT m.id, m.started_at, m.ended_at, m.mission, m.success, m.total_cost, m.summary, m.source,
                      ar.task_id, ar.agent, ar.success, ar.cost, ar.duration_ms, ar.content, ar.artifacts
               FROM missions m
               LEFT JOIN agent_results ar ON m.id = ar.mission_id
               WHERE m.id = ?
               ORDER BY ar.id""",
            (mission_id,),
        ) as cur:
            rows = await cur.fetchall()
        if not rows:
            return None
        m = rows[0]
        return {
            "id": m[0],
            "started_at": m[1],
            "ended_at": m[2],
            "mission": m[3],
            "success": bool(m[4]),
            "total_cost": m[5],
            "summary": m[6],
            "source": m[7] or "web",
            "results": [
                {
                    "task_id": r[8],
                    "agent": r[9],
                    "success": bool(r[10]),
                    "cost": r[11],
                    "duration_ms": r[12],
                    "content": r[13],
                    "artifacts": _safe_json(r[14]),
                }
                for r in rows
                if r[8] is not None
            ],
        }

    async def get_mission_trace(self, mission_id: int) -> dict | None:
        """Phase 5: trace timeline용 — 미션 trace_id + span 단위 실행 기록 반환."""
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        async with self._conn.execute(
            "SELECT id, trace_id, started_at, ended_at, mission, success "
            "FROM missions WHERE id = ?",
            (mission_id,),
        ) as cur:
            m = await cur.fetchone()
        if not m:
            return None
        async with self._conn.execute(
            "SELECT task_id, agent, success, cost, duration_ms, "
            "       span_id, parent_task_id, started_at "
            "FROM agent_results WHERE mission_id = ? ORDER BY id",
            (mission_id,),
        ) as cur:
            rows = await cur.fetchall()
        return {
            "id": m[0],
            "trace_id": m[1],
            "started_at": m[2],
            "ended_at": m[3],
            "mission": m[4],
            "success": bool(m[5]),
            "spans": [
                {
                    "task_id": r[0],
                    "agent": r[1],
                    "success": bool(r[2]),
                    "cost": r[3],
                    "duration_ms": r[4],
                    "span_id": r[5],
                    "parent_task_id": r[6],
                    "started_at": r[7],
                }
                for r in rows
            ],
        }

    async def get_project_memory(self, working_dir: str, limit: int = 3) -> list[dict]:
        """프로젝트 메모리 — 같은 작업 폴더에서 성공한 최근 미션의 요약 (오래된 순 반환)."""
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        async with self._conn.execute(
            "SELECT mission, summary FROM missions "
            "WHERE working_dir = ? AND success = 1 AND summary IS NOT NULL AND summary != '' "
            "ORDER BY id DESC LIMIT ?",
            (working_dir, limit),
        ) as cur:
            rows = await cur.fetchall()
        return [
            {"mission": r[0][:200], "summary": r[1][:500]}
            for r in reversed(rows)
        ]

    # ── 예약 미션 (v5: scheduled_missions) ───────────────────────────────────

    async def list_schedules(self) -> list[dict]:
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        async with self._conn.execute(
            "SELECT id, name, mission, schedule_type, schedule_value, enabled, "
            "       working_dir, model, effort, notify_telegram, last_run_at, next_run_at, created_at "
            "FROM scheduled_missions ORDER BY id"
        ) as cur:
            rows = await cur.fetchall()
        return [self._sched_row(r) for r in rows]

    @staticmethod
    def _sched_row(r: tuple) -> dict:
        return {
            "id": r[0], "name": r[1], "mission": r[2],
            "schedule_type": r[3], "schedule_value": _safe_json_obj(r[4]),
            "enabled": bool(r[5]), "working_dir": r[6], "model": r[7], "effort": r[8],
            "notify_telegram": bool(r[9]), "last_run_at": r[10], "next_run_at": r[11],
            "created_at": r[12],
        }

    async def create_schedule(
        self, name: str, mission: str, schedule_type: str, schedule_value: dict,
        next_run_at: float, working_dir: str | None = None,
        model: str | None = None, effort: str | None = None,
        notify_telegram: bool = True,
    ) -> int:
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        cur = await self._conn.execute(
            "INSERT INTO scheduled_missions "
            "(name, mission, schedule_type, schedule_value, enabled, working_dir, model, effort, "
            " notify_telegram, next_run_at, created_at) "
            "VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)",
            (name, mission, schedule_type, json.dumps(schedule_value, ensure_ascii=False),
             working_dir, model, effort, int(notify_telegram), next_run_at, time.time()),
        )
        await self._conn.commit()
        return int(cur.lastrowid or 0)

    async def update_schedule(self, schedule_id: int, fields: dict) -> None:
        """부분 갱신 — 허용 컬럼만. schedule_value는 dict로 받으면 JSON 직렬화."""
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        allowed = {"name", "mission", "schedule_type", "schedule_value", "enabled",
                   "working_dir", "model", "effort", "notify_telegram", "next_run_at", "last_run_at"}
        sets, vals = [], []
        for k, v in fields.items():
            if k not in allowed:
                continue
            if k == "schedule_value" and isinstance(v, dict):
                v = json.dumps(v, ensure_ascii=False)
            if k in ("enabled", "notify_telegram"):
                v = int(bool(v))
            sets.append(f"{k} = ?")
            vals.append(v)
        if not sets:
            return
        vals.append(schedule_id)
        await self._conn.execute(
            f"UPDATE scheduled_missions SET {', '.join(sets)} WHERE id = ?", vals
        )
        await self._conn.commit()

    async def delete_schedule(self, schedule_id: int) -> None:
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        await self._conn.execute("DELETE FROM scheduled_missions WHERE id = ?", (schedule_id,))
        await self._conn.commit()

    async def get_schedule(self, schedule_id: int) -> dict | None:
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        async with self._conn.execute(
            "SELECT id, name, mission, schedule_type, schedule_value, enabled, "
            "       working_dir, model, effort, notify_telegram, last_run_at, next_run_at, created_at "
            "FROM scheduled_missions WHERE id = ?", (schedule_id,)
        ) as cur:
            r = await cur.fetchone()
        return self._sched_row(r) if r else None

    async def due_schedules(self, now: float) -> list[dict]:
        """실행 시각이 지난 활성 스케줄 목록."""
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        async with self._conn.execute(
            "SELECT id, name, mission, schedule_type, schedule_value, enabled, "
            "       working_dir, model, effort, notify_telegram, last_run_at, next_run_at, created_at "
            "FROM scheduled_missions WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?",
            (now,),
        ) as cur:
            rows = await cur.fetchall()
        return [self._sched_row(r) for r in rows]

    # ── 뉴스 브리핑 워치 (v6: news_watches) ──────────────────────────────────

    @staticmethod
    def _news_row(r: tuple) -> dict:
        return {
            "id": r[0], "keyword": r[1], "time": r[2], "enabled": bool(r[3]),
            "notify_telegram": bool(r[4]), "last_run_at": r[5], "next_run_at": r[6],
            "last_items": _safe_json(r[7]), "created_at": r[8],
            "days": _safe_json(r[9]),  # [0..6] 월=0, 빈 배열 = 매일
            "limit_count": r[10] or 10,
        }

    _NEWS_COLS = ("id, keyword, time, enabled, notify_telegram, "
                  "last_run_at, next_run_at, last_items, created_at, days, limit_count")

    async def list_news_watches(self) -> list[dict]:
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        async with self._conn.execute(
            f"SELECT {self._NEWS_COLS} FROM news_watches ORDER BY id"
        ) as cur:
            rows = await cur.fetchall()
        return [self._news_row(r) for r in rows]

    async def get_news_watch(self, watch_id: int) -> dict | None:
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        async with self._conn.execute(
            f"SELECT {self._NEWS_COLS} FROM news_watches WHERE id = ?", (watch_id,)
        ) as cur:
            r = await cur.fetchone()
        return self._news_row(r) if r else None

    async def create_news_watch(
        self, keyword: str, time_str: str, next_run_at: float,
        notify_telegram: bool = True, days: list[int] | None = None,
        limit_count: int = 10,
    ) -> int:
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        cur = await self._conn.execute(
            "INSERT INTO news_watches "
            "(keyword, time, enabled, notify_telegram, next_run_at, created_at, days, limit_count) "
            "VALUES (?, ?, 1, ?, ?, ?, ?, ?)",
            (keyword, time_str, int(notify_telegram), next_run_at, time.time(),
             json.dumps(days or [], ensure_ascii=False), limit_count),
        )
        await self._conn.commit()
        return int(cur.lastrowid or 0)

    async def update_news_watch(self, watch_id: int, fields: dict) -> None:
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        allowed = {"keyword", "time", "enabled", "notify_telegram",
                   "last_run_at", "next_run_at", "last_items", "days", "limit_count"}
        sets, vals = [], []
        for k, v in fields.items():
            if k not in allowed:
                continue
            if k in ("last_items", "days") and isinstance(v, list):
                v = json.dumps(v, ensure_ascii=False)
            if k in ("enabled", "notify_telegram"):
                v = int(bool(v))
            sets.append(f"{k} = ?")
            vals.append(v)
        if not sets:
            return
        vals.append(watch_id)
        await self._conn.execute(
            f"UPDATE news_watches SET {', '.join(sets)} WHERE id = ?", vals
        )
        await self._conn.commit()

    async def delete_news_watch(self, watch_id: int) -> None:
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        await self._conn.execute("DELETE FROM news_watches WHERE id = ?", (watch_id,))
        await self._conn.commit()

    async def due_news_watches(self, now: float) -> list[dict]:
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        async with self._conn.execute(
            f"SELECT {self._NEWS_COLS} FROM news_watches "
            "WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?",
            (now,),
        ) as cur:
            rows = await cur.fetchall()
        return [self._news_row(r) for r in rows]

    async def get_missions_context(self, ids: list[int], max_per_mission: int = 400) -> list[dict]:
        """탭 히스토리용 경량 컨텍스트 반환 (mission, summary, success, total_cost)."""
        if not ids or not self._conn:
            return []
        placeholders = ",".join("?" * len(ids))
        async with self._conn.execute(
            f"SELECT id, mission, summary, success, total_cost FROM missions "
            f"WHERE id IN ({placeholders}) ORDER BY started_at ASC",
            ids,
        ) as cur:
            rows = await cur.fetchall()
        result = []
        for r in rows:
            summary = (r[2] or "")[:max_per_mission]
            result.append({
                "id": r[0],
                "mission": r[1][:200],
                "summary": summary,
                "success": bool(r[3]),
                "total_cost": float(r[4]),
            })
        return result

    async def get_today_stats(self) -> dict:
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        today = datetime.now(timezone.utc).strftime('%Y-%m-%d')
        async with self._conn.execute(
            "SELECT COUNT(*), COALESCE(SUM(total_cost), 0) "
            "FROM missions WHERE date(started_at, 'unixepoch') = ?",
            (today,),
        ) as cur:
            row = await cur.fetchone()
        return {
            "count": int(row[0]) if row else 0,
            "cost": float(row[1]) if row else 0.0,
        }

    async def total_cost(self) -> float:
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        async with self._conn.execute("SELECT COALESCE(SUM(total_cost), 0) FROM missions") as cur:
            row = await cur.fetchone()
        return float(row[0]) if row else 0.0

    async def count_missions(self) -> int:
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        async with self._conn.execute("SELECT COUNT(*) FROM missions") as cur:
            row = await cur.fetchone()
        return int(row[0]) if row else 0

    async def recent_missions_since(self, cutoff_ts: float) -> list[dict]:
        """cutoff_ts 이후 미션 목록을 SQL WHERE로 필터링해 반환한다."""
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")
        async with self._conn.execute(
            "SELECT id, started_at, success, total_cost "
            "FROM missions WHERE started_at >= ? ORDER BY started_at",
            (cutoff_ts,),
        ) as cur:
            rows = await cur.fetchall()
        return [
            {
                "id": r[0],
                "started_at": r[1],
                "success": bool(r[2]),
                "total_cost": r[3],
            }
            for r in rows
        ]
