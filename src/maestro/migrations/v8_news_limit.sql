-- Migration v8: 뉴스 워치별 수집 기사 수 (1~10)
-- 롤백(SQLite 3.35+): ALTER TABLE news_watches DROP COLUMN limit_count

ALTER TABLE news_watches ADD COLUMN limit_count INTEGER NOT NULL DEFAULT 10;
