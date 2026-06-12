-- Migration v12: 관심종목 순서 변경 지원
-- 롤백(SQLite 3.35+): ALTER TABLE ticker_watches DROP COLUMN sort_order

ALTER TABLE ticker_watches ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;

-- 기존 행은 id 순서를 초기 정렬값으로
UPDATE ticker_watches SET sort_order = id WHERE sort_order = 0;
