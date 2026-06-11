-- Migration v7: 뉴스 워치 요일 선택
-- days: JSON 배열 [0..6] (월=0). NULL/빈 배열 = 매일
-- 롤백(SQLite 3.35+): ALTER TABLE news_watches DROP COLUMN days

ALTER TABLE news_watches ADD COLUMN days TEXT;
