-- Migration v4: missions.source 추가 — 미션 입력 경로 구분
-- 값: 'web' (MAESTRO UI) | 'telegram' (텔레그램 봇) | 'cli'
-- 기존 row는 'web'으로 backfill (UI에서 입력된 것으로 간주)
-- 롤백(SQLite 3.35+): ALTER TABLE missions DROP COLUMN source

ALTER TABLE missions ADD COLUMN source TEXT;

UPDATE missions SET source = 'web' WHERE source IS NULL;
