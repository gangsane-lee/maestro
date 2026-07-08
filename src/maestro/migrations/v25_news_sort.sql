-- Migration v25: 뉴스 브리핑 키워드(워치) 순서 변경 지원
-- 키워드 카드 ▲▼로 위/아래 재배치 → sort_order로 정렬 보존 (v12 ticker_watches와 동일 패턴)
-- 롤백(SQLite 3.35+): ALTER TABLE news_watches DROP COLUMN sort_order

ALTER TABLE news_watches ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;

-- 기존 행은 id 순서를 초기 정렬값으로.
-- 전체가 아직 미정렬(모두 0)일 때만 백필 — schema_migrations 유실 등으로 재실행돼도
-- 이미 사용자가 재배치한(첫 항목 sort_order=0) 순서를 덮어쓰지 않게 한다.
UPDATE news_watches SET sort_order = id
WHERE sort_order = 0
  AND NOT EXISTS (SELECT 1 FROM news_watches WHERE sort_order <> 0);
