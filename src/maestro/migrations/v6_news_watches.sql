-- Migration v6: 뉴스 브리핑 키워드 워치
-- 키워드별로 매일 정해진 시간에 Google News TOP 10 (제목+링크)을 수집해
-- 텔레그램 발송 + last_items에 저장 (UI 표시용)
-- 롤백(SQLite 3.35+): DROP TABLE news_watches

CREATE TABLE IF NOT EXISTS news_watches (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    keyword     TEXT    NOT NULL,
    time        TEXT    NOT NULL DEFAULT '08:00',  -- 매일 실행 시각 HH:MM
    enabled     INTEGER NOT NULL DEFAULT 1,
    notify_telegram INTEGER NOT NULL DEFAULT 1,
    last_run_at REAL,
    next_run_at REAL,
    last_items  TEXT,                              -- JSON: [{title, link, source, published}]
    created_at  REAL    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_news_next ON news_watches(enabled, next_run_at);
