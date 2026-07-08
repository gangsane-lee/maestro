-- v27: query-path indexes. agent_results.mission_id had no index, so mission
-- detail (LEFT JOIN) and trace timeline (WHERE mission_id) full-scanned the
-- table; missions.started_at backs today-stats / history range / 7-day stats;
-- (working_dir, success) backs the project-memory lookup on every mission POST.
-- Rollback:
--   DROP INDEX IF EXISTS idx_agent_results_mission;
--   DROP INDEX IF EXISTS idx_agent_results_started;
--   DROP INDEX IF EXISTS idx_missions_started;
--   DROP INDEX IF EXISTS idx_missions_workdir;
-- ASCII-only comments on purpose (see v26 note).

CREATE INDEX IF NOT EXISTS idx_agent_results_mission ON agent_results(mission_id);
CREATE INDEX IF NOT EXISTS idx_agent_results_started ON agent_results(started_at);
CREATE INDEX IF NOT EXISTS idx_missions_started ON missions(started_at);
CREATE INDEX IF NOT EXISTS idx_missions_workdir ON missions(working_dir, success);
