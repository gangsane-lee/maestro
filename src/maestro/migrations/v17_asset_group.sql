-- v17: 자산 '영역'(그룹) 컬럼 — 같은 영역끼리 묶어 표시 + 영역/항목 순서 관리
-- 예: 부동산, 금융자산, 연금, 현금성, 대출 등. sort_order는 영역 내 항목 순서.
ALTER TABLE assets ADD COLUMN group_name TEXT DEFAULT '';
