-- 관심종목 섹터 — 사용자가 종목을 섹터별로 묶어 비교(증권 관심종목 탭).
ALTER TABLE ticker_watches ADD COLUMN sector TEXT DEFAULT '기타';
