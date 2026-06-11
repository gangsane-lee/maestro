-- Migration v2: trace_id / span_id / parent_task_id 컬럼 추가
-- 적용 시점: Phase 3 (현재 미적용 — 본 파일은 작성만)
-- 롤백: 새 컬럼은 DROP COLUMN으로 제거 가능 (SQLite 3.35+)

-- missions 테이블: 미션당 1개의 trace_id
ALTER TABLE missions ADD COLUMN trace_id TEXT;

-- agent_results 테이블: 각 태스크의 span 정보
ALTER TABLE agent_results ADD COLUMN trace_id       TEXT;
ALTER TABLE agent_results ADD COLUMN span_id        TEXT;
ALTER TABLE agent_results ADD COLUMN parent_task_id TEXT;

-- 조회 가속: trace 단위로 모든 span을 빠르게 찾을 수 있어야 함
CREATE INDEX IF NOT EXISTS idx_agent_results_trace ON agent_results(trace_id);
CREATE INDEX IF NOT EXISTS idx_missions_trace      ON missions(trace_id);

-- 기존 데이터 backfill: trace_id = 'legacy_' || id (무중단, 의미는 미션과 1:1)
UPDATE missions
SET    trace_id = 'legacy_' || id
WHERE  trace_id IS NULL;

UPDATE agent_results
SET    trace_id = (
           SELECT 'legacy_' || id FROM missions WHERE id = agent_results.mission_id
       )
WHERE  trace_id IS NULL;
