-- v19: 경제 메모리칩(스터디북) — 원문 기입 + 분석된 구조화 지식 누적
-- study_notes: 사용자가 기입한 원문(감사·재분석용). study_entries: 분석 에이전트가
-- 분해·분류한 지식 단위(책의 한 조각). 종목/섹터/이벤트/개념으로 누적, 캘린더·챕터로 조회.

CREATE TABLE IF NOT EXISTS study_notes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    raw_text    TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'filed',   -- pending | filed
    entry_count INTEGER NOT NULL DEFAULT 0,
    created_at  REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS study_entries (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    note_id     INTEGER,                          -- 원문 출처(study_notes.id), NULL=직접/시드
    kind        TEXT NOT NULL DEFAULT 'concept',  -- event | ticker | sector | concept
    title       TEXT NOT NULL DEFAULT '',
    summary     TEXT NOT NULL DEFAULT '',
    body        TEXT NOT NULL DEFAULT '',         -- 정리된 마크다운
    ticker      TEXT NOT NULL DEFAULT '',         -- 정규화된 종목코드/티커 (없으면 '')
    sector      TEXT NOT NULL DEFAULT '',
    event_date  TEXT NOT NULL DEFAULT '',         -- YYYY-MM-DD (kind=event일 때)
    event_kind  TEXT NOT NULL DEFAULT '',         -- earnings|rate|election|product|macro|other
    importance  INTEGER NOT NULL DEFAULT 3,       -- 1~5
    sentiment   TEXT NOT NULL DEFAULT 'neutral',  -- bull|bear|neutral
    tags        TEXT NOT NULL DEFAULT '[]',       -- json 배열
    source      TEXT NOT NULL DEFAULT 'user',     -- user | seed
    pinned      INTEGER NOT NULL DEFAULT 0,
    archived    INTEGER NOT NULL DEFAULT 0,
    created_at  REAL NOT NULL,
    updated_at  REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_study_entries_ticker  ON study_entries(ticker);
CREATE INDEX IF NOT EXISTS idx_study_entries_sector  ON study_entries(sector);
CREATE INDEX IF NOT EXISTS idx_study_entries_kind    ON study_entries(kind);
CREATE INDEX IF NOT EXISTS idx_study_entries_evdate  ON study_entries(event_date);
CREATE INDEX IF NOT EXISTS idx_study_entries_created ON study_entries(created_at);
