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

    def _check_conn(self) -> None:
        """연결 보장 — 미연결 시 RuntimeError. 모든 쿼리 메서드의 가드."""
        if not self._conn:
            raise RuntimeError("DB 연결 없음. initialize()를 먼저 호출하세요.")

    async def _update_partial(
        self,
        table: str,
        row_id: int,
        fields: dict,
        *,
        allowed: set[str],
        json_fields: set[str],
        bool_fields: set[str],
    ) -> None:
        """허용 컬럼만 부분 갱신 (id=? 기준). json_fields는 dict/list면 JSON 직렬화,
        bool_fields는 0/1로 변환. table은 호출부가 넘기는 상수만 사용(사용자 입력 아님)."""
        self._check_conn()
        sets: list[str] = []
        vals: list = []
        for k, v in fields.items():
            if k not in allowed:
                continue
            if k in json_fields and isinstance(v, (dict, list)):
                v = json.dumps(v, ensure_ascii=False)
            if k in bool_fields:
                v = int(bool(v))
            sets.append(f"{k} = ?")
            vals.append(v)
        if not sets:
            return
        vals.append(row_id)
        await self._conn.execute(
            f"UPDATE {table} SET {', '.join(sets)} WHERE id = ?", vals
        )
        await self._conn.commit()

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
        self._check_conn()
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
        self._check_conn()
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
        self._check_conn()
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
        self._check_conn()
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
        self._check_conn()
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
        self._check_conn()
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
        self._check_conn()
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
        self._check_conn()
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
        self._check_conn()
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
        await self._update_partial(
            "scheduled_missions", schedule_id, fields,
            allowed={"name", "mission", "schedule_type", "schedule_value", "enabled",
                     "working_dir", "model", "effort", "notify_telegram",
                     "next_run_at", "last_run_at"},
            json_fields={"schedule_value"},
            bool_fields={"enabled", "notify_telegram"},
        )

    async def delete_schedule(self, schedule_id: int) -> None:
        self._check_conn()
        await self._conn.execute("DELETE FROM scheduled_missions WHERE id = ?", (schedule_id,))
        await self._conn.commit()

    async def get_schedule(self, schedule_id: int) -> dict | None:
        self._check_conn()
        async with self._conn.execute(
            "SELECT id, name, mission, schedule_type, schedule_value, enabled, "
            "       working_dir, model, effort, notify_telegram, last_run_at, next_run_at, created_at "
            "FROM scheduled_missions WHERE id = ?", (schedule_id,)
        ) as cur:
            r = await cur.fetchone()
        return self._sched_row(r) if r else None

    async def due_schedules(self, now: float) -> list[dict]:
        """실행 시각이 지난 활성 스케줄 목록."""
        self._check_conn()
        async with self._conn.execute(
            "SELECT id, name, mission, schedule_type, schedule_value, enabled, "
            "       working_dir, model, effort, notify_telegram, last_run_at, next_run_at, created_at "
            "FROM scheduled_missions WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?",
            (now,),
        ) as cur:
            rows = await cur.fetchall()
        return [self._sched_row(r) for r in rows]

    # ── 앱 설정 (v11: app_settings) ──────────────────────────────────────────

    async def get_setting(self, key: str) -> str | None:
        self._check_conn()
        async with self._conn.execute(
            "SELECT value FROM app_settings WHERE key = ?", (key,)
        ) as cur:
            row = await cur.fetchone()
        return row[0] if row else None

    async def set_setting(self, key: str, value: str) -> None:
        self._check_conn()
        await self._conn.execute(
            "INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            (key, value, time.time()),
        )
        await self._conn.commit()

    # ── 보유종목 (v10: holdings_snapshot, 수동 관리) ─────────────────────────
    # KIS 계좌가 비어 있을 때 사용자가 직접 관리하는 보유 목록. 한 종목당 1행으로
    # 취급하며 현재가는 조회 시 yfinance 실시간으로 덮어쓴다.

    async def list_holdings(self) -> list[dict]:
        self._check_conn()
        async with self._conn.execute(
            "SELECT id, symbol, name, market, quantity, avg_price, current_price,"
            "       eval_amount, eval_pnl, pnl_rate, snapped_at"
            " FROM holdings_snapshot ORDER BY market, symbol"
        ) as cur:
            cols = [d[0] for d in cur.description]
            return [dict(zip(cols, r)) for r in await cur.fetchall()]

    async def add_holding(
        self, symbol: str, name: str, market: str, quantity: float, avg_price: float
    ) -> int:
        self._check_conn()
        cur = await self._conn.execute(
            "INSERT INTO holdings_snapshot "
            "(symbol, name, market, quantity, avg_price, current_price, eval_amount, eval_pnl, pnl_rate, snapped_at) "
            "VALUES (?, ?, ?, ?, ?, 0, 0, 0, 0, ?)",
            (symbol, name, market, quantity, avg_price, time.time()),
        )
        await self._conn.commit()
        return int(cur.lastrowid or 0)

    async def update_holding(self, holding_id: int, fields: dict) -> None:
        self._check_conn()
        allowed = {"symbol", "name", "market", "quantity", "avg_price"}
        sets, vals = [], []
        for k, v in fields.items():
            if k in allowed:
                sets.append(f"{k} = ?")
                vals.append(v)
        if not sets:
            return
        vals.append(holding_id)
        await self._conn.execute(
            f"UPDATE holdings_snapshot SET {', '.join(sets)} WHERE id = ?", vals
        )
        await self._conn.commit()

    async def delete_holding(self, holding_id: int) -> None:
        self._check_conn()
        await self._conn.execute("DELETE FROM holdings_snapshot WHERE id = ?", (holding_id,))
        await self._conn.commit()

    # ── 자산 스냅샷 (v13: asset_snapshots, 일별 추이) ────────────────────────

    _SNAP_COLS = ("date, total_asset, eval_amount, purchase_amount, eval_pnl, "
                  "realized_pnl, pnl_rate, cash_deposit, usd_krw")

    @staticmethod
    def _snap_row(r: tuple) -> dict:
        keys = ["date", "total_asset", "eval_amount", "purchase_amount", "eval_pnl",
                "realized_pnl", "pnl_rate", "cash_deposit", "usd_krw"]
        return dict(zip(keys, r))

    async def upsert_asset_snapshot(self, date: str, vals: dict) -> None:
        """하루 1행 upsert (같은 날짜면 덮어씀 — 00:00 재실행/수동 갱신 대비)."""
        self._check_conn()
        cols = ["total_asset", "eval_amount", "purchase_amount", "eval_pnl",
                "realized_pnl", "pnl_rate", "cash_deposit", "usd_krw"]
        await self._conn.execute(
            "INSERT INTO asset_snapshots "
            "(date, total_asset, eval_amount, purchase_amount, eval_pnl, realized_pnl, "
            " pnl_rate, cash_deposit, usd_krw, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(date) DO UPDATE SET "
            "total_asset=excluded.total_asset, eval_amount=excluded.eval_amount, "
            "purchase_amount=excluded.purchase_amount, eval_pnl=excluded.eval_pnl, "
            "realized_pnl=excluded.realized_pnl, pnl_rate=excluded.pnl_rate, "
            "cash_deposit=excluded.cash_deposit, usd_krw=excluded.usd_krw",
            (date, *(float(vals.get(c, 0) or 0) for c in cols), time.time()),
        )
        await self._conn.commit()

    async def list_asset_snapshots(self, start: str = "", end: str = "") -> list[dict]:
        self._check_conn()
        q = f"SELECT {self._SNAP_COLS} FROM asset_snapshots"
        conds: list[str] = []
        params: list[str] = []
        if start:
            conds.append("date >= ?")
            params.append(start)
        if end:
            conds.append("date <= ?")
            params.append(end)
        if conds:
            q += " WHERE " + " AND ".join(conds)
        q += " ORDER BY date"
        async with self._conn.execute(q, params) as cur:
            rows = await cur.fetchall()
        return [self._snap_row(r) for r in rows]

    async def latest_snapshot_date(self) -> str | None:
        self._check_conn()
        async with self._conn.execute(
            "SELECT MAX(date) FROM asset_snapshots"
        ) as cur:
            row = await cur.fetchone()
        return row[0] if row and row[0] else None

    # ── 관심종목 워치 (v9: ticker_watches) ──────────────────────────────────

    async def list_ticker_watches(self) -> list[dict]:
        self._check_conn()
        async with self._conn.execute(
            "SELECT id, symbol, label, created_at FROM ticker_watches ORDER BY sort_order, id"
        ) as cur:
            rows = await cur.fetchall()
        return [{"id": r[0], "symbol": r[1], "label": r[2], "created_at": r[3]} for r in rows]

    async def create_ticker_watch(self, symbol: str, label: str | None) -> int:
        self._check_conn()
        # 신규 항목은 맨 뒤로 — 현재 최대 sort_order + 1
        async with self._conn.execute(
            "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM ticker_watches"
        ) as cur0:
            next_order = (await cur0.fetchone())[0]
        cur = await self._conn.execute(
            "INSERT OR IGNORE INTO ticker_watches (symbol, label, created_at, sort_order) "
            "VALUES (?, ?, ?, ?)",
            (symbol, label, time.time(), next_order),
        )
        await self._conn.commit()
        if cur.lastrowid:
            return int(cur.lastrowid)
        async with self._conn.execute(
            "SELECT id FROM ticker_watches WHERE symbol = ?", (symbol,)
        ) as cur2:
            row = await cur2.fetchone()
        return int(row[0]) if row else 0

    async def delete_ticker_watch(self, watch_id: int) -> None:
        self._check_conn()
        await self._conn.execute("DELETE FROM ticker_watches WHERE id = ?", (watch_id,))
        await self._conn.commit()

    async def reorder_ticker_watches(self, ordered_ids: list[int]) -> None:
        """주어진 id 순서대로 sort_order를 재배정 (0,1,2,...)."""
        self._check_conn()
        await self._conn.executemany(
            "UPDATE ticker_watches SET sort_order = ? WHERE id = ?",
            [(order, wid) for order, wid in enumerate(ordered_ids)],
        )
        await self._conn.commit()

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
        self._check_conn()
        async with self._conn.execute(
            f"SELECT {self._NEWS_COLS} FROM news_watches ORDER BY id"
        ) as cur:
            rows = await cur.fetchall()
        return [self._news_row(r) for r in rows]

    async def get_news_watch(self, watch_id: int) -> dict | None:
        self._check_conn()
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
        self._check_conn()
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
        await self._update_partial(
            "news_watches", watch_id, fields,
            allowed={"keyword", "time", "enabled", "notify_telegram",
                     "last_run_at", "next_run_at", "last_items", "days", "limit_count"},
            json_fields={"last_items", "days"},
            bool_fields={"enabled", "notify_telegram"},
        )

    async def delete_news_watch(self, watch_id: int) -> None:
        self._check_conn()
        await self._conn.execute("DELETE FROM news_watches WHERE id = ?", (watch_id,))
        await self._conn.commit()

    async def due_news_watches(self, now: float) -> list[dict]:
        self._check_conn()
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
        self._check_conn()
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

    async def agent_stats_since(self, cutoff: float) -> dict[str, dict]:
        """에이전트별 실행 수·비용 합 (cutoff 이후) — 도메인 분포·비용 인사이트용."""
        self._check_conn()
        async with self._conn.execute(
            "SELECT agent, COUNT(*), COALESCE(SUM(cost), 0) FROM agent_results "
            "WHERE started_at >= ? GROUP BY agent",
            (cutoff,),
        ) as cur:
            rows = await cur.fetchall()
        return {r[0]: {"count": r[1], "cost": round(r[2], 6)} for r in rows}

    async def total_cost(self) -> float:
        self._check_conn()
        async with self._conn.execute("SELECT COALESCE(SUM(total_cost), 0) FROM missions") as cur:
            row = await cur.fetchone()
        return float(row[0]) if row else 0.0

    async def count_missions(self) -> int:
        self._check_conn()
        async with self._conn.execute("SELECT COUNT(*) FROM missions") as cur:
            row = await cur.fetchone()
        return int(row[0]) if row else 0

    async def recent_missions_since(self, cutoff_ts: float) -> list[dict]:
        """cutoff_ts 이후 미션 목록을 SQL WHERE로 필터링해 반환한다."""
        self._check_conn()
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
