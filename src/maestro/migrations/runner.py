"""DB 마이그레이션 러너 — idempotent.

web/main.py lifespan과 main.py(CLI) 양쪽에서 storage.initialize() 직후
run_pending()을 호출한다 — 어느 진입점이든 스키마 최신 보장.

특징:
- `schema_migrations(version INTEGER PRIMARY KEY, applied_at REAL)` 테이블로 버전 추적
- migration 파일은 `vN_*.sql` 명명, N으로 정렬해 순차 적용
- 한 번 적용된 버전은 다시 적용 안 함
"""

from __future__ import annotations

import re
import time
from pathlib import Path

import aiosqlite
import structlog

logger = structlog.get_logger()

_MIGRATIONS_DIR = Path(__file__).parent


_VERSION_RE = re.compile(r"^v(\d+)_.+\.sql$")


def _discover_migrations() -> list[tuple[int, Path]]:
    """vN_*.sql 파일을 찾아 (version, path) 정렬 리스트로 반환."""
    found: list[tuple[int, Path]] = []
    for p in _MIGRATIONS_DIR.glob("v*_*.sql"):
        m = _VERSION_RE.match(p.name)
        if m:
            found.append((int(m.group(1)), p))
    found.sort(key=lambda x: x[0])
    return found


async def _ensure_version_table(db: aiosqlite.Connection) -> None:
    await db.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations ("
        "  version    INTEGER PRIMARY KEY,"
        "  applied_at REAL    NOT NULL"
        ")"
    )
    await db.commit()


async def _applied_versions(db: aiosqlite.Connection) -> set[int]:
    cur = await db.execute("SELECT version FROM schema_migrations")
    rows = await cur.fetchall()
    return {r[0] for r in rows}


def _split_statements(sql: str) -> list[str]:
    """SQL 스크립트를 ';' 기준 단문으로 분리.

    주석 줄을 먼저 제거한 뒤 분리한다 — 주석 안의 ';'가 문장을 쪼개는 것 방지.
    본 프로젝트 마이그레이션 정책상 문자열 리터럴 안에 ';'가 들어가는 SQL은 쓰지 않는다.
    """
    code_lines = [
        ln for ln in sql.splitlines()
        if ln.strip() and not ln.strip().startswith("--")
    ]
    statements: list[str] = []
    for chunk in "\n".join(code_lines).split(";"):
        stmt = chunk.strip()
        if stmt:
            statements.append(stmt)
    return statements


async def _apply_tolerant(db: aiosqlite.Connection, sql: str, file_name: str) -> None:
    """statement 단위 적용 — 'duplicate column name'만 skip (additive 마이그레이션 idempotency).

    스키마가 코드 DDL로 이미 생성된 DB(또는 부분 적용된 DB)에서 ALTER ADD COLUMN이
    중복 오류를 내더라도, 인덱스 생성·backfill 같은 나머지 문장은 계속 적용한다.
    """
    for stmt in _split_statements(sql):
        try:
            await db.execute(stmt)
        except aiosqlite.OperationalError as exc:
            if "duplicate column name" in str(exc).lower():
                logger.warning(
                    "migration_stmt_skipped_duplicate_column",
                    file=file_name,
                    statement=stmt[:120],
                )
                continue
            raise


async def run_pending(db_path: Path) -> list[int]:
    """미적용된 마이그레이션을 순차 실행. 적용된 버전 리스트 반환."""
    applied: list[int] = []
    async with aiosqlite.connect(str(db_path)) as db:
        await _ensure_version_table(db)
        already = await _applied_versions(db)
        for version, path in _discover_migrations():
            if version in already:
                continue
            sql = path.read_text("utf-8")
            try:
                await _apply_tolerant(db, sql, path.name)
                await db.execute(
                    "INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)",
                    (version, time.time()),
                )
                await db.commit()
                logger.info("migration_applied", version=version, file=path.name)
                applied.append(version)
            except Exception as exc:
                logger.error(
                    "migration_failed",
                    version=version,
                    file=path.name,
                    error=str(exc),
                )
                raise
    return applied


__all__ = ["run_pending"]
