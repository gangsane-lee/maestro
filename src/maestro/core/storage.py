"""SQLite 기반 미션 로그 + 비용 기록 (aiosqlite)."""

from __future__ import annotations

import asyncio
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
        # 동시 미션이 단일 커넥션을 공유하므로 다중구문 쓰기의 원자성 보호용 직렬화 락.
        self._write_lock = asyncio.Lock()

    async def initialize(self) -> None:
        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = await aiosqlite.connect(str(self._db_path))
        # 공유 커넥션 잠금 경합 완화: WAL 모드 + busy_timeout(잠금 시 5초 재시도)
        await self._conn.execute("PRAGMA journal_mode=WAL")
        await self._conn.execute("PRAGMA busy_timeout=5000")
        # WAL+NORMAL: 커밋마다 fsync하는 FULL 대신 체크포인트 시점만 동기화.
        # 앱 크래시에는 안전, 정전 시 최근 커밋 유실 가능 — 로컬 미션 로그 특성상 수용.
        # (synchronous는 커넥션별 설정이라 매 연결 직후 적용해야 함)
        await self._conn.execute("PRAGMA synchronous=NORMAL")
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
        async with self._write_lock:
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
        async with self._write_lock:
            await self._conn.execute(
                "UPDATE missions SET ended_at=?, success=?, total_cost=?, summary=? WHERE id=?",
                (ended_at, int(success), total_cost, summary, db_id),
            )
            if results:
                await self._insert_agent_results(db_id, results)
            await self._conn.commit()

    async def fail_orphaned_drafts(self, ended_at: float) -> int:
        """미완료 draft(ended_at IS NULL)를 실패로 마감한다.

        프로세스 시작 시점엔 실행 중인 미션이 없으므로, ended_at이 비어 있는 행은
        직전 크래시/강제종료로 중단된 고아 미션이다. 실패로 표시해 히스토리를 정리한다.
        반환: 정리된 행 수.
        """
        self._check_conn()
        async with self._write_lock:
            cur = await self._conn.execute(
                "UPDATE missions SET ended_at=?, success=0, "
                "summary=COALESCE(NULLIF(summary,''), '백엔드 재시작으로 중단된 미션') "
                "WHERE ended_at IS NULL",
                (ended_at,),
            )
            await self._conn.commit()
        return cur.rowcount or 0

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
        async with self._write_lock:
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

    async def missions_in_range(self, since: float, until: float, limit: int = 500) -> list[dict]:
        """started_at이 [since, until) 구간인 미션 목록 (최신순). 히스토리 날짜범위 조회용."""
        self._check_conn()
        async with self._conn.execute(
            "SELECT id, started_at, mission, success, total_cost, source "
            "FROM missions WHERE started_at >= ? AND started_at < ? ORDER BY id DESC LIMIT ?",
            (since, until, limit),
        ) as cur:
            rows = await cur.fetchall()
        return [
            {"id": r[0], "started_at": r[1], "mission": r[2], "success": bool(r[3]),
             "total_cost": r[4], "source": r[5] or "web"}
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
            "       eval_amount, eval_pnl, pnl_rate, purchase_fx, snapped_at"
            " FROM holdings_snapshot ORDER BY market, symbol"
        ) as cur:
            cols = [d[0] for d in cur.description]
            return [dict(zip(cols, r)) for r in await cur.fetchall()]

    async def add_holding(
        self, symbol: str, name: str, market: str, quantity: float, avg_price: float,
        purchase_fx: float = 0,
    ) -> int:
        self._check_conn()
        cur = await self._conn.execute(
            "INSERT INTO holdings_snapshot "
            "(symbol, name, market, quantity, avg_price, current_price, eval_amount, eval_pnl, pnl_rate, purchase_fx, snapped_at) "
            "VALUES (?, ?, ?, ?, ?, 0, 0, 0, 0, ?, ?)",
            (symbol, name, market, quantity, avg_price, purchase_fx, time.time()),
        )
        await self._conn.commit()
        return int(cur.lastrowid or 0)

    async def update_holding(self, holding_id: int, fields: dict) -> None:
        self._check_conn()
        allowed = {"symbol", "name", "market", "quantity", "avg_price", "purchase_fx"}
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

    async def latest_networth_snapshot_date(self) -> str | None:
        """자산 탭 순자산 스냅샷의 최신 날짜 — 자동 스냅샷 주기 판정용(증권과 분리)."""
        self._check_conn()
        async with self._conn.execute(
            "SELECT MAX(date) FROM networth_snapshots"
        ) as cur:
            row = await cur.fetchone()
        return row[0] if row and row[0] else None

    async def get_asset_snapshot(self, date: str) -> dict | None:
        self._check_conn()
        async with self._conn.execute(
            f"SELECT {self._SNAP_COLS} FROM asset_snapshots WHERE date = ?", (date,)
        ) as cur:
            row = await cur.fetchone()
        return self._snap_row(row) if row else None

    async def delete_asset_snapshot(self, date: str) -> int:
        """잘못 들어간 일별 스냅샷 1건 삭제. 삭제된 행 수 반환."""
        self._check_conn()
        cur = await self._conn.execute("DELETE FROM asset_snapshots WHERE date = ?", (date,))
        await self._conn.commit()
        return cur.rowcount or 0

    async def update_asset_snapshot(self, date: str, fields: dict) -> int:
        """일별 스냅샷 부분 수정 (수기 보정용). 허용 숫자 컬럼만. 수정 행 수 반환."""
        self._check_conn()
        allowed = {"total_asset", "eval_amount", "purchase_amount", "eval_pnl",
                   "realized_pnl", "pnl_rate", "cash_deposit", "usd_krw"}
        sets: list[str] = []
        vals: list[float] = []
        for k, v in fields.items():
            if k in allowed and v is not None:
                sets.append(f"{k} = ?")
                vals.append(float(v))
        if not sets:
            return 0
        vals.append(date)  # type: ignore[arg-type]
        cur = await self._conn.execute(
            f"UPDATE asset_snapshots SET {', '.join(sets)} WHERE date = ?", vals
        )
        await self._conn.commit()
        return cur.rowcount or 0

    # ── 보유종목 일별 스냅샷 (v15: holding_snapshots, 종목별 추이) ──────────────

    _HOLD_SNAP_COLS = ("date, symbol, name, market, quantity, avg_price, "
                       "current_price, eval_amount_krw, eval_pnl_krw, pnl_rate")
    _HOLD_SNAP_KEYS = ["date", "symbol", "name", "market", "quantity", "avg_price",
                       "current_price", "eval_amount_krw", "eval_pnl_krw", "pnl_rate"]
    _HOLD_SNAP_NUM = {"quantity", "avg_price", "current_price",
                      "eval_amount_krw", "eval_pnl_krw", "pnl_rate"}

    async def replace_holding_snapshots(self, date: str, rows: list[dict]) -> int:
        """해당 날짜의 종목 스냅샷을 통째로 교체(재실행/수동갱신 대비). 저장 행 수 반환."""
        self._check_conn()
        async with self._write_lock:
            await self._conn.execute("DELETE FROM holding_snapshots WHERE date = ?", (date,))
            now = time.time()
            for r in rows:
                sym = r.get("symbol")
                if not sym:
                    continue
                await self._conn.execute(
                    "INSERT INTO holding_snapshots "
                    "(date, symbol, name, market, quantity, avg_price, current_price, "
                    " eval_amount_krw, eval_pnl_krw, pnl_rate, created_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (date, str(sym), r.get("name"), r.get("market"),
                     float(r.get("quantity") or 0), float(r.get("avg_price") or 0),
                     float(r.get("current_price") or 0), float(r.get("eval_amount_krw") or 0),
                     float(r.get("eval_pnl_krw") or 0), float(r.get("pnl_rate") or 0), now),
                )
            await self._conn.commit()
        return len(rows)

    async def list_holding_snapshots(self, start: str = "", end: str = "",
                                     symbol: str = "") -> list[dict]:
        self._check_conn()
        q = f"SELECT {self._HOLD_SNAP_COLS} FROM holding_snapshots"
        conds: list[str] = []
        params: list[str] = []
        if start:
            conds.append("date >= ?")
            params.append(start)
        if end:
            conds.append("date <= ?")
            params.append(end)
        if symbol:
            conds.append("symbol = ?")
            params.append(symbol)
        if conds:
            q += " WHERE " + " AND ".join(conds)
        q += " ORDER BY date, symbol"
        async with self._conn.execute(q, params) as cur:
            rows = await cur.fetchall()
        return [dict(zip(self._HOLD_SNAP_KEYS, r)) for r in rows]

    async def delete_holding_snapshot(self, date: str, symbol: str = "") -> int:
        """종목 스냅샷 삭제. symbol 지정 시 1건, 미지정 시 해당 날짜 전체. 삭제 행 수 반환."""
        self._check_conn()
        if symbol:
            cur = await self._conn.execute(
                "DELETE FROM holding_snapshots WHERE date = ? AND symbol = ?", (date, symbol))
        else:
            cur = await self._conn.execute(
                "DELETE FROM holding_snapshots WHERE date = ?", (date,))
        await self._conn.commit()
        return cur.rowcount or 0

    async def update_holding_snapshot(self, date: str, symbol: str, fields: dict) -> int:
        """종목 스냅샷 1건 부분 수정 (수기 보정용). 허용 숫자 컬럼만. 수정 행 수 반환."""
        self._check_conn()
        sets: list[str] = []
        vals: list = []
        for k, v in fields.items():
            if k in self._HOLD_SNAP_NUM and v is not None:
                sets.append(f"{k} = ?")
                vals.append(float(v))
        if not sets:
            return 0
        vals.extend([date, symbol])
        cur = await self._conn.execute(
            f"UPDATE holding_snapshots SET {', '.join(sets)} WHERE date = ? AND symbol = ?", vals
        )
        await self._conn.commit()
        return cur.rowcount or 0

    # ── 순자산 관리 (v16: assets + networth/asset_item 스냅샷) ───────────────────

    _ASSET_KEYS = ["id", "name", "amount", "kind", "memo", "group_name",
                   "institution", "horizon", "sort_order"]

    async def list_assets(self) -> list[dict]:
        self._check_conn()
        async with self._conn.execute(
            "SELECT id, name, amount, kind, memo, group_name, institution, horizon, sort_order "
            "FROM assets ORDER BY sort_order, id"
        ) as cur:
            rows = await cur.fetchall()
        return [dict(zip(self._ASSET_KEYS, r)) for r in rows]

    async def create_asset(self, name: str, amount: float, kind: str = "asset",
                           memo: str = "", group_name: str = "", institution: str = "",
                           horizon: str = "current", sort_order: int = 0) -> int:
        self._check_conn()
        now = time.time()
        cur = await self._conn.execute(
            "INSERT INTO assets (name, amount, kind, memo, group_name, institution, horizon, "
            "sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (name, float(amount), kind, memo, group_name, institution, horizon,
             int(sort_order), now, now),
        )
        await self._conn.commit()
        return cur.lastrowid or 0

    async def update_asset(self, asset_id: int, fields: dict) -> int:
        self._check_conn()
        allowed = {"name", "amount", "kind", "memo", "group_name", "institution", "horizon", "sort_order"}
        sets: list[str] = []
        vals: list = []
        for k, v in fields.items():
            if k in allowed and v is not None:
                sets.append(f"{k} = ?")
                vals.append(float(v) if k in ("amount", "sort_order") else v)
        if not sets:
            return 0
        sets.append("updated_at = ?")
        vals.append(time.time())
        vals.append(asset_id)
        cur = await self._conn.execute(
            f"UPDATE assets SET {', '.join(sets)} WHERE id = ?", vals)
        await self._conn.commit()
        return cur.rowcount or 0

    async def reorder_assets(self, ids: list[int]) -> int:
        """주어진 순서대로 sort_order를 0..n으로 재할당."""
        self._check_conn()
        for idx, aid in enumerate(ids):
            await self._conn.execute(
                "UPDATE assets SET sort_order = ? WHERE id = ?", (idx, int(aid)))
        await self._conn.commit()
        return len(ids)

    async def delete_asset(self, asset_id: int) -> int:
        self._check_conn()
        cur = await self._conn.execute("DELETE FROM assets WHERE id = ?", (asset_id,))
        await self._conn.commit()
        return cur.rowcount or 0

    # 전체 순자산 스냅샷
    _NW_KEYS = ["date", "total_asset", "total_liability", "net_worth", "securities"]

    async def upsert_networth_snapshot(self, date: str, vals: dict) -> None:
        self._check_conn()
        cols = ["total_asset", "total_liability", "net_worth", "securities"]
        await self._conn.execute(
            "INSERT INTO networth_snapshots "
            "(date, total_asset, total_liability, net_worth, securities, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(date) DO UPDATE SET "
            "total_asset=excluded.total_asset, total_liability=excluded.total_liability, "
            "net_worth=excluded.net_worth, securities=excluded.securities",
            (date, *(float(vals.get(c, 0) or 0) for c in cols), time.time()),
        )
        await self._conn.commit()

    async def list_networth_snapshots(self, start: str = "", end: str = "") -> list[dict]:
        self._check_conn()
        q = "SELECT date, total_asset, total_liability, net_worth, securities FROM networth_snapshots"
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
        return [dict(zip(self._NW_KEYS, r)) for r in rows]

    async def delete_networth_snapshot(self, date: str) -> int:
        self._check_conn()
        cur = await self._conn.execute("DELETE FROM networth_snapshots WHERE date = ?", (date,))
        await self._conn.commit()
        return cur.rowcount or 0

    async def update_networth_snapshot(self, date: str, fields: dict) -> int:
        self._check_conn()
        allowed = {"total_asset", "total_liability", "net_worth", "securities"}
        sets: list[str] = []
        vals: list = []
        for k, v in fields.items():
            if k in allowed and v is not None:
                sets.append(f"{k} = ?")
                vals.append(float(v))
        if not sets:
            return 0
        vals.append(date)
        cur = await self._conn.execute(
            f"UPDATE networth_snapshots SET {', '.join(sets)} WHERE date = ?", vals)
        await self._conn.commit()
        return cur.rowcount or 0

    # 개별 자산 스냅샷 (항목별 추이)
    _AI_KEYS = ["date", "name", "kind", "amount"]

    async def replace_asset_item_snapshots(self, date: str, rows: list[dict]) -> int:
        """해당 날짜의 항목 스냅샷을 통째로 교체. PK가 (date, name)이라 동일 이름 항목은 합산."""
        self._check_conn()
        async with self._write_lock:
            await self._conn.execute("DELETE FROM asset_item_snapshots WHERE date = ?", (date,))
            now = time.time()
            agg: dict[str, dict] = {}
            for r in rows:
                nm = (r.get("name") or "").strip()
                if not nm:
                    continue
                cur = agg.get(nm)
                if cur:
                    cur["amount"] += float(r.get("amount") or 0)
                else:
                    agg[nm] = {"kind": r.get("kind", "asset"), "amount": float(r.get("amount") or 0)}
            for nm, v in agg.items():
                await self._conn.execute(
                    "INSERT INTO asset_item_snapshots (date, name, kind, amount, created_at) "
                    "VALUES (?, ?, ?, ?, ?)",
                    (date, nm, v["kind"], v["amount"], now),
                )
            await self._conn.commit()
        return len(agg)

    async def list_asset_item_snapshots(self, start: str = "", end: str = "") -> list[dict]:
        self._check_conn()
        q = "SELECT date, name, kind, amount FROM asset_item_snapshots"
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
        q += " ORDER BY date, name"
        async with self._conn.execute(q, params) as cur:
            rows = await cur.fetchall()
        return [dict(zip(self._AI_KEYS, r)) for r in rows]

    async def delete_asset_item_snapshot(self, date: str, name: str = "") -> int:
        self._check_conn()
        if name:
            cur = await self._conn.execute(
                "DELETE FROM asset_item_snapshots WHERE date = ? AND name = ?", (date, name))
        else:
            cur = await self._conn.execute(
                "DELETE FROM asset_item_snapshots WHERE date = ?", (date,))
        await self._conn.commit()
        return cur.rowcount or 0

    async def update_asset_item_snapshot(self, date: str, name: str, amount: float) -> int:
        self._check_conn()
        cur = await self._conn.execute(
            "UPDATE asset_item_snapshots SET amount = ? WHERE date = ? AND name = ?",
            (float(amount), date, name))
        await self._conn.commit()
        return cur.rowcount or 0

    # ── 관심종목 워치 (v9: ticker_watches) ──────────────────────────────────

    async def list_ticker_watches(self) -> list[dict]:
        self._check_conn()
        async with self._conn.execute(
            "SELECT id, symbol, label, created_at, COALESCE(sector,'기타') "
            "FROM ticker_watches ORDER BY sort_order, id"
        ) as cur:
            rows = await cur.fetchall()
        return [{"id": r[0], "symbol": r[1], "label": r[2], "created_at": r[3], "sector": r[4] or "기타"} for r in rows]

    async def create_ticker_watch(self, symbol: str, label: str | None, sector: str = "기타") -> int:
        self._check_conn()
        # 신규 항목은 맨 뒤로 — 현재 최대 sort_order + 1
        async with self._conn.execute(
            "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM ticker_watches"
        ) as cur0:
            next_order = (await cur0.fetchone())[0]
        cur = await self._conn.execute(
            "INSERT OR IGNORE INTO ticker_watches (symbol, label, created_at, sort_order, sector) "
            "VALUES (?, ?, ?, ?, ?)",
            (symbol, label, time.time(), next_order, sector or "기타"),
        )
        await self._conn.commit()
        if cur.lastrowid:
            return int(cur.lastrowid)
        # 이미 있으면 섹터/라벨만 갱신 후 기존 id 반환
        await self._conn.execute(
            "UPDATE ticker_watches SET sector = ?, label = COALESCE(?, label) WHERE symbol = ?",
            (sector or "기타", label, symbol))
        await self._conn.commit()
        async with self._conn.execute(
            "SELECT id FROM ticker_watches WHERE symbol = ?", (symbol,)
        ) as cur2:
            row = await cur2.fetchone()
        return int(row[0]) if row else 0

    async def update_ticker_watch(self, watch_id: int, fields: dict) -> None:
        """관심종목 부분 수정 (sector/label)."""
        self._check_conn()
        allowed = {"sector", "label"}
        sets = {k: v for k, v in fields.items() if k in allowed}
        if not sets:
            return
        cols = ", ".join(f"{k} = ?" for k in sets)
        await self._conn.execute(
            f"UPDATE ticker_watches SET {cols} WHERE id = ?", [*sets.values(), watch_id])
        await self._conn.commit()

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

    # ── 전역 알림 로그 (v21: notifications) ───────────────────────────────────

    async def log_notification(self, category: str, title: str, message: str = "",
                               ref: str = "") -> int:
        """알림 1건 적재 후 id 반환. (gating 없이 무조건 기록 — 게이팅은 notify()가 담당)"""
        self._check_conn()
        cur = await self._conn.execute(
            "INSERT INTO notifications (category, title, message, ref, created_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (category, title[:200], message[:2000], ref[:80], time.time()),
        )
        await self._conn.commit()
        return cur.lastrowid

    async def notify(self, category: str, title: str, message: str = "",
                     ref: str = "") -> int | None:
        """카테고리 on/off(setting 'notify_{category}', 기본 on) 확인 후 알림 기록.
        꺼져 있으면 None 반환(기록 안 함)."""
        if await self.get_setting(f"notify_{category}") == "0":
            return None
        return await self.log_notification(category, title, message, ref)

    async def list_notifications(self, limit: int = 100, offset: int = 0,
                                 category: str = "") -> list[dict]:
        self._check_conn()
        conds, params = ["1=1"], []
        if category:
            conds.append("category = ?")
            params.append(category)
        params.extend([limit, offset])
        sql = ("SELECT id, category, title, message, ref, read, created_at FROM notifications "
               f"WHERE {' AND '.join(conds)} ORDER BY created_at DESC LIMIT ? OFFSET ?")
        async with self._conn.execute(sql, params) as cur:
            rows = await cur.fetchall()
        cols = ["id", "category", "title", "message", "ref", "read", "created_at"]
        out = []
        for r in rows:
            d = dict(zip(cols, r))
            d["read"] = bool(d["read"])
            out.append(d)
        return out

    async def count_unread_notifications(self) -> int:
        self._check_conn()
        async with self._conn.execute(
            "SELECT COUNT(*) FROM notifications WHERE read = 0"
        ) as cur:
            return (await cur.fetchone())[0]

    async def mark_notifications_read(self, ids: list[int] | None = None) -> int:
        """ids 지정 시 해당 건만, None이면 전체 읽음 처리. 변경 건수 반환."""
        self._check_conn()
        if ids:
            ph = ",".join("?" for _ in ids)
            cur = await self._conn.execute(
                f"UPDATE notifications SET read = 1 WHERE id IN ({ph})", ids)
        else:
            cur = await self._conn.execute("UPDATE notifications SET read = 1 WHERE read = 0")
        await self._conn.commit()
        return cur.rowcount

    async def delete_notification(self, notif_id: int) -> int:
        self._check_conn()
        cur = await self._conn.execute("DELETE FROM notifications WHERE id = ?", (notif_id,))
        await self._conn.commit()
        return cur.rowcount

    # ── 뉴스 브리핑 워치 (v6: news_watches) ──────────────────────────────────

    @staticmethod
    def _news_row(r: tuple) -> dict:
        return {
            "id": r[0], "keyword": r[1], "time": r[2], "enabled": bool(r[3]),
            "notify_telegram": bool(r[4]), "last_run_at": r[5], "next_run_at": r[6],
            "last_items": _safe_json(r[7]), "created_at": r[8],
            "days": _safe_json(r[9]),  # [0..6] 월=0, 빈 배열 = 매일
            "limit_count": r[10] or 10,
            "bot_ids": _safe_json(r[11]),  # 발송 봇 id 목록, [] = 활성 봇 전체
            "sort_order": r[12] or 0,  # 키워드 카드 표시 순서 (v25, ▲▼ 재배치)
        }

    _NEWS_COLS = ("id, keyword, time, enabled, notify_telegram, "
                  "last_run_at, next_run_at, last_items, created_at, days, limit_count, "
                  "bot_ids, sort_order")

    async def list_news_watches(self) -> list[dict]:
        self._check_conn()
        async with self._conn.execute(
            f"SELECT {self._NEWS_COLS} FROM news_watches ORDER BY sort_order, id"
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
        limit_count: int = 10, bot_ids: list[int] | None = None,
    ) -> int:
        self._check_conn()
        # 신규 키워드는 맨 뒤로 — 현재 최대 sort_order + 1
        async with self._conn.execute(
            "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM news_watches"
        ) as cur0:
            next_order = (await cur0.fetchone())[0]
        cur = await self._conn.execute(
            "INSERT INTO news_watches "
            "(keyword, time, enabled, notify_telegram, next_run_at, created_at, days, limit_count, bot_ids, sort_order) "
            "VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?)",
            (keyword, time_str, int(notify_telegram), next_run_at, time.time(),
             json.dumps(days or [], ensure_ascii=False), limit_count,
             json.dumps(bot_ids or [], ensure_ascii=False), next_order),
        )
        await self._conn.commit()
        return int(cur.lastrowid or 0)

    async def update_news_watch(self, watch_id: int, fields: dict) -> None:
        await self._update_partial(
            "news_watches", watch_id, fields,
            allowed={"keyword", "time", "enabled", "notify_telegram",
                     "last_run_at", "next_run_at", "last_items", "days", "limit_count", "bot_ids"},
            json_fields={"last_items", "days", "bot_ids"},
            bool_fields={"enabled", "notify_telegram"},
        )

    async def delete_news_watch(self, watch_id: int) -> None:
        self._check_conn()
        await self._conn.execute("DELETE FROM news_watches WHERE id = ?", (watch_id,))
        await self._conn.commit()

    async def reorder_news_watches(self, ordered_ids: list[int]) -> None:
        """주어진 id 순서대로 sort_order를 0..n으로 재배정 (키워드 ▲▼ 순서 변경)."""
        self._check_conn()
        await self._conn.executemany(
            "UPDATE news_watches SET sort_order = ? WHERE id = ?",
            [(order, int(wid)) for order, wid in enumerate(ordered_ids)],
        )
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

    # ── 뉴스 봇 계정 (v24: news_bots) ─────────────────────────────────────────
    # 뉴스 브리핑을 보낼 텔레그램 봇. admin에서 관리하며 워치(news_watches.bot_ids)가 참조.

    @staticmethod
    def _bot_row(r: tuple) -> dict:
        return {
            "id": r[0], "name": r[1], "token": r[2], "chat_id": r[3] or "",
            "enabled": bool(r[4]), "note": r[5] or "", "created_at": r[6],
        }

    _BOT_COLS = "id, name, token, chat_id, enabled, note, created_at"

    async def list_news_bots(self) -> list[dict]:
        self._check_conn()
        async with self._conn.execute(
            f"SELECT {self._BOT_COLS} FROM news_bots ORDER BY id"
        ) as cur:
            rows = await cur.fetchall()
        return [self._bot_row(r) for r in rows]

    async def get_news_bot(self, bot_id: int) -> dict | None:
        self._check_conn()
        async with self._conn.execute(
            f"SELECT {self._BOT_COLS} FROM news_bots WHERE id = ?", (bot_id,)
        ) as cur:
            r = await cur.fetchone()
        return self._bot_row(r) if r else None

    async def create_news_bot(
        self, name: str, token: str, chat_id: str = "",
        note: str = "", enabled: bool = True,
    ) -> int:
        self._check_conn()
        cur = await self._conn.execute(
            "INSERT INTO news_bots (name, token, chat_id, enabled, note, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (name, token, chat_id, int(enabled), note, time.time()),
        )
        await self._conn.commit()
        return int(cur.lastrowid or 0)

    async def update_news_bot(self, bot_id: int, fields: dict) -> None:
        await self._update_partial(
            "news_bots", bot_id, fields,
            allowed={"name", "token", "chat_id", "enabled", "note"},
            json_fields=set(),
            bool_fields={"enabled"},
        )

    async def delete_news_bot(self, bot_id: int) -> None:
        self._check_conn()
        await self._conn.execute("DELETE FROM news_bots WHERE id = ?", (bot_id,))
        await self._conn.commit()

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
        # date(started_at,'unixepoch') 비교는 컬럼에 함수를 씌워 인덱스를 못 탄다 —
        # UTC 자정 epoch 범위 비교로 재작성 (기준일 의미는 기존과 동일한 UTC).
        start = datetime.now(timezone.utc).replace(
            hour=0, minute=0, second=0, microsecond=0,
        ).timestamp()
        async with self._conn.execute(
            "SELECT COUNT(*), COALESCE(SUM(total_cost), 0) "
            "FROM missions WHERE started_at >= ? AND started_at < ?",
            (start, start + 86400),
        ) as cur:
            row = await cur.fetchone()
        return {
            "count": int(row[0]) if row else 0,
            "cost": float(row[1]) if row else 0.0,
        }

    async def success_rate_recent(self, limit: int = 1000) -> float:
        """최근 limit건의 성공률(%) — SQL 집계로 계산 (풀 로드 회피).

        진행 중(ended_at NULL) 미션은 success=0으로 집계돼 기존
        recent_missions 기반 계산과 동일한 값을 낸다.
        """
        self._check_conn()
        async with self._conn.execute(
            "SELECT COUNT(*), COALESCE(SUM(success), 0) FROM "
            "(SELECT success FROM missions ORDER BY id DESC LIMIT ?) AS s",
            (limit,),
        ) as cur:
            row = await cur.fetchone()
        total = int(row[0]) if row else 0
        if total == 0:
            return 0.0
        return float(row[1]) / total * 100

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

    # ── 경제 메모리칩(스터디북) ────────────────────────────────────────────────
    _STUDY_COLS = (
        "id, note_id, kind, title, summary, body, ticker, sector, event_date, "
        "event_kind, importance, sentiment, tags, source, pinned, archived, "
        "created_at, updated_at, book"
    )

    def _study_row(self, r: tuple) -> dict:
        d = dict(zip(self._STUDY_COLS.split(", "), r))
        try:
            d["tags"] = json.loads(d.get("tags") or "[]")
        except (json.JSONDecodeError, TypeError):
            d["tags"] = []
        d["pinned"] = bool(d.get("pinned"))
        d["archived"] = bool(d.get("archived"))
        return d

    async def create_study_note(self, raw_text: str, status: str = "filed") -> int:
        self._check_conn()
        cur = await self._conn.execute(
            "INSERT INTO study_notes (raw_text, status, entry_count, created_at) VALUES (?, ?, 0, ?)",
            (raw_text, status, time.time()),
        )
        await self._conn.commit()
        return int(cur.lastrowid)

    async def add_study_entries(self, note_id: int | None, entries: list[dict],
                                source: str = "user", book: str = "기본") -> list[int]:
        """분석된 지식 단위를 저장(book=탭). 생성된 id 목록 반환."""
        self._check_conn()
        now = time.time()
        book = (book or "기본").strip()[:40] or "기본"
        ids: list[int] = []
        for e in entries:
            cur = await self._conn.execute(
                "INSERT INTO study_entries "
                "(note_id, kind, title, summary, body, ticker, sector, event_date, "
                " event_kind, importance, sentiment, tags, source, book, pinned, archived, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)",
                (note_id, str(e.get("kind") or "concept"), str(e.get("title") or "")[:200],
                 str(e.get("summary") or "")[:1000], str(e.get("body") or ""),
                 str(e.get("ticker") or "")[:20], str(e.get("sector") or "")[:40],
                 str(e.get("event_date") or "")[:10], str(e.get("event_kind") or "")[:20],
                 int(e.get("importance") or 3), str(e.get("sentiment") or "neutral")[:10],
                 json.dumps(e.get("tags") or [], ensure_ascii=False), source, book, now, now),
            )
            ids.append(int(cur.lastrowid))
        if note_id is not None:
            await self._conn.execute(
                "UPDATE study_notes SET entry_count = ? WHERE id = ?", (len(ids), note_id))
        await self._conn.commit()
        return ids

    async def list_study_entries(self, *, ticker: str = "", sector: str = "",
                                 kind: str = "", date_from: str = "", date_to: str = "",
                                 q: str = "", book: str = "", include_archived: bool = False) -> list[dict]:
        self._check_conn()
        conds: list[str] = []
        params: list = []
        if book:
            conds.append("book = ?")
            params.append(book)
        if ticker:
            conds.append("ticker = ?")
            params.append(ticker)
        if sector:
            conds.append("sector = ?")
            params.append(sector)
        if kind:
            conds.append("kind = ?")
            params.append(kind)
        if date_from:
            conds.append("event_date >= ?")
            params.append(date_from)
        if date_to:
            conds.append("event_date <= ?")
            params.append(date_to)
        if q:
            conds.append("(title LIKE ? OR summary LIKE ? OR body LIKE ? OR tags LIKE ?)")
            like = f"%{q}%"
            params += [like, like, like, like]
        if not include_archived:
            conds.append("archived = 0")
        sql = f"SELECT {self._STUDY_COLS} FROM study_entries"
        if conds:
            sql += " WHERE " + " AND ".join(conds)
        sql += " ORDER BY pinned DESC, created_at DESC"
        async with self._conn.execute(sql, params) as cur:
            rows = await cur.fetchall()
        return [self._study_row(r) for r in rows]

    async def list_study_events(self, date_from: str = "", date_to: str = "",
                                book: str = "") -> list[dict]:
        """캘린더용 — kind='event' 항목(날짜 오름차순). 날짜 미정('')도 포함해
        프런트가 '날짜 미정' 버킷으로 보여줄 수 있게 한다(실적발표 등 누락 방지)."""
        self._check_conn()
        conds = ["kind = 'event'", "archived = 0"]
        params: list = []
        if book:
            conds.append("book = ?")
            params.append(book)
        if date_from:
            conds.append("event_date >= ?")
            params.append(date_from)
        if date_to:
            conds.append("event_date <= ?")
            params.append(date_to)
        sql = (f"SELECT {self._STUDY_COLS} FROM study_entries WHERE "
               + " AND ".join(conds) + " ORDER BY event_date ASC")
        async with self._conn.execute(sql, params) as cur:
            rows = await cur.fetchall()
        return [self._study_row(r) for r in rows]

    async def list_study_books(self) -> list[str]:
        """현재 사용 중인 탭(book) 목록 — 항목이 있는 책 이름."""
        self._check_conn()
        async with self._conn.execute(
            "SELECT DISTINCT book FROM study_entries WHERE archived = 0 AND book != '' ORDER BY book"
        ) as cur:
            return [r[0] for r in await cur.fetchall()]

    async def study_index(self) -> dict:
        """목차 — 섹터/티커별 건수 집계."""
        self._check_conn()
        async with self._conn.execute(
            "SELECT sector, ticker, COUNT(*) FROM study_entries "
            "WHERE archived = 0 AND kind != 'event' GROUP BY sector, ticker"
        ) as cur:
            rows = await cur.fetchall()
        return {"groups": [{"sector": r[0], "ticker": r[1], "count": r[2]} for r in rows]}

    async def update_study_entry(self, entry_id: int, fields: dict) -> int:
        self._check_conn()
        allowed = {"kind", "title", "summary", "body", "ticker", "sector", "event_date",
                   "event_kind", "importance", "sentiment", "tags", "pinned", "archived"}
        sets: list[str] = []
        params: list = []
        for k, v in fields.items():
            if k not in allowed:
                continue
            if k == "tags":
                v = json.dumps(v or [], ensure_ascii=False)
            if k in ("pinned", "archived"):
                v = 1 if v else 0
            sets.append(f"{k} = ?")
            params.append(v)
        if not sets:
            return 0
        sets.append("updated_at = ?")
        params.append(time.time())
        params.append(entry_id)
        cur = await self._conn.execute(
            f"UPDATE study_entries SET {', '.join(sets)} WHERE id = ?", params)
        await self._conn.commit()
        return cur.rowcount

    async def delete_study_entry(self, entry_id: int) -> int:
        self._check_conn()
        cur = await self._conn.execute("DELETE FROM study_entries WHERE id = ?", (entry_id,))
        await self._conn.commit()
        return cur.rowcount

    async def count_study_entries_since(self, cutoff_ts: float) -> int:
        self._check_conn()
        async with self._conn.execute(
            "SELECT COUNT(*) FROM study_entries WHERE created_at >= ? AND archived = 0",
            (cutoff_ts,),
        ) as cur:
            row = await cur.fetchone()
        return int(row[0]) if row else 0

    async def study_event_exists(self, title: str, event_date: str) -> bool:
        """시드 중복 방지용 — 동일 제목·날짜 이벤트 존재 여부."""
        self._check_conn()
        async with self._conn.execute(
            "SELECT 1 FROM study_entries WHERE title = ? AND event_date = ? LIMIT 1",
            (title, event_date),
        ) as cur:
            return await cur.fetchone() is not None

    # ── 반영 이력(커밋 로그) — study_notes를 그대로 재사용 ──────────────────────
    async def list_study_notes(self) -> list[dict]:
        """노트(=커밋)별 현재 살아있는 entry 수·제목 요약·상태. 최신순."""
        self._check_conn()
        async with self._conn.execute(
            "SELECT n.id, n.raw_text, n.status, n.entry_count, n.created_at, "
            "COUNT(e.id) AS live_count, GROUP_CONCAT(e.title, ' / ') AS titles "
            "FROM study_notes n LEFT JOIN study_entries e ON e.note_id = n.id "
            "GROUP BY n.id ORDER BY n.created_at DESC"
        ) as cur:
            cols = [d[0] for d in cur.description]
            return [dict(zip(cols, r)) for r in await cur.fetchall()]

    async def delete_study_entries_by_note(self, note_id: int) -> int:
        """해당 노트(커밋)가 만든 entry 전부 삭제 — 원복용. 삭제 행 수 반환."""
        self._check_conn()
        cur = await self._conn.execute("DELETE FROM study_entries WHERE note_id = ?", (note_id,))
        await self._conn.commit()
        return cur.rowcount

    async def set_study_note_status(self, note_id: int, status: str) -> int:
        self._check_conn()
        cur = await self._conn.execute(
            "UPDATE study_notes SET status = ? WHERE id = ?", (status, note_id))
        await self._conn.commit()
        return cur.rowcount

    # ── 사용자 계정 (v23: users — 로그인 + ADMIN 유저 관리) ──────────────────────
    # 로컬 단일 사용자 관리용. password는 관리 그리드에서 표시/편집하므로 평문 저장.
    # fixed=1(기본 sa 계정)은 수정·삭제 불가 — 라우트 계층에서 차단.
    _USER_COLS = "id, username, password, is_admin, note, active, fixed, nickname"

    @staticmethod
    def _user_row(r: tuple) -> dict:
        return {
            "id": r[0], "username": r[1], "password": r[2],
            "is_admin": bool(r[3]), "note": r[4] or "", "active": bool(r[5]),
            "fixed": bool(r[6]), "nickname": r[7] or "",
        }

    async def list_users(self) -> list[dict]:
        self._check_conn()
        async with self._conn.execute(
            f"SELECT {self._USER_COLS} FROM users ORDER BY fixed DESC, id ASC"
        ) as cur:
            rows = await cur.fetchall()
        return [self._user_row(r) for r in rows]

    async def get_user(self, user_id: int) -> dict | None:
        self._check_conn()
        async with self._conn.execute(
            f"SELECT {self._USER_COLS} FROM users WHERE id = ?",
            (user_id,),
        ) as cur:
            r = await cur.fetchone()
        return self._user_row(r) if r else None

    async def get_user_by_username(self, username: str) -> dict | None:
        self._check_conn()
        async with self._conn.execute(
            f"SELECT {self._USER_COLS} FROM users WHERE username = ?",
            (username,),
        ) as cur:
            r = await cur.fetchone()
        return self._user_row(r) if r else None

    async def create_user(self, username: str, password: str, is_admin: bool,
                          note: str, active: bool, nickname: str = "") -> int:
        self._check_conn()
        cur = await self._conn.execute(
            "INSERT INTO users (username, password, is_admin, note, active, fixed, created_at, nickname) "
            "VALUES (?, ?, ?, ?, ?, 0, ?, ?)",
            (username, password, int(is_admin), note, int(active), time.time(), nickname),
        )
        await self._conn.commit()
        if cur.lastrowid is None:
            raise RuntimeError("사용자 생성 실패")
        return cur.lastrowid

    async def update_user(self, user_id: int, fields: dict) -> None:
        await self._update_partial(
            "users", user_id, fields,
            allowed={"username", "password", "is_admin", "note", "active", "nickname"},
            json_fields=set(),
            bool_fields={"is_admin", "active"},
        )

    async def delete_user(self, user_id: int) -> int:
        self._check_conn()
        cur = await self._conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
        await self._conn.commit()
        return cur.rowcount
