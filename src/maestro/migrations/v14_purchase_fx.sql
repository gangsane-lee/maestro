-- Migration v14: 보유종목 매입환율 (환차손익 분리)
-- 미국장 종목의 매입 시점 USD/KRW 환율. 0이면 '미설정' → 현재 환율로 폴백(기존 동작).
-- 원화 평가손익을 (현재가×현재환율 − 평단가×매입환율)로 계산해 환율 변동분을 반영한다.
-- 롤백(SQLite 3.35+): ALTER TABLE holdings_snapshot DROP COLUMN purchase_fx

ALTER TABLE holdings_snapshot ADD COLUMN purchase_fx REAL NOT NULL DEFAULT 0;
