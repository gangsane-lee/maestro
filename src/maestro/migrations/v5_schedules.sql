-- Migration v5: 예약 미션 + 프로젝트 메모리 기반
-- 1) missions.working_dir — 같은 작업 폴더의 과거 미션 요약을 "프로젝트 메모리"로 주입하기 위한 키
-- 2) scheduled_missions — 정기/예약 미션 (스케줄러 루프가 폴링)
-- 롤백(SQLite 3.35+): ALTER TABLE missions DROP COLUMN working_dir / DROP TABLE scheduled_missions

ALTER TABLE missions ADD COLUMN working_dir TEXT;

CREATE TABLE IF NOT EXISTS scheduled_missions (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    name           TEXT    NOT NULL,
    mission        TEXT    NOT NULL,
    schedule_type  TEXT    NOT NULL,            -- 'daily' | 'weekly' | 'interval'
    schedule_value TEXT    NOT NULL,            -- JSON: {"time":"08:00"} | {"dow":0,"time":"08:00"} | {"minutes":60}
    enabled        INTEGER NOT NULL DEFAULT 1,
    working_dir    TEXT,
    model          TEXT,
    effort         TEXT,
    notify_telegram INTEGER NOT NULL DEFAULT 1, -- 완료 시 텔레그램 알림 여부
    last_run_at    REAL,
    next_run_at    REAL,
    created_at     REAL    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sched_next ON scheduled_missions(enabled, next_run_at);
