-- v20: 메모리북 탭(book) — 항목을 여러 노트북(탭)으로 분류해 탭별 표시
ALTER TABLE study_entries ADD COLUMN book TEXT DEFAULT '기본';
CREATE INDEX IF NOT EXISTS idx_study_entries_book ON study_entries(book);
