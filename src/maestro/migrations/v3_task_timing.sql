-- Migration v3: agent_results.started_at 추가 (Phase 5 — trace timeline)
-- 각 task 실행 시작 시각(epoch sec). duration_ms와 조합해 gantt 렌더링.
-- 기존 row는 NULL 유지 — frontend는 NULL이면 순서 기반 렌더링으로 폴백.
-- 롤백(SQLite 3.35+): ALTER TABLE agent_results DROP COLUMN started_at

ALTER TABLE agent_results ADD COLUMN started_at REAL;
