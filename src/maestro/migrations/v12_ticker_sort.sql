-- Migration v12: 관심종목 순서 변경 지원
-- 롤백(SQLite 3.35+): ALTER TABLE ticker_watches DROP COLUMN sort_order

ALTER TABLE ticker_watches ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;

-- 기존 행은 id 순서를 초기 정렬값으로 (전체가 미정렬일 때만 — 재실행 시 재배치 보존)
UPDATE ticker_watches SET sort_order = id
WHERE sort_order = 0
  AND NOT EXISTS (SELECT 1 FROM ticker_watches WHERE sort_order <> 0);
