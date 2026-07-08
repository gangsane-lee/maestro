-- v16: 순자산 관리 (자산 탭) — 사용자 정의 자산/부채 + 일별 전체·개별 스냅샷
-- 증권 기말자산은 자동 포함분(스냅샷 시 합산)이며 여기 assets 테이블엔 저장하지 않는다.
CREATE TABLE IF NOT EXISTS assets (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  amount      REAL NOT NULL DEFAULT 0,    -- 원(KRW)
  kind        TEXT NOT NULL DEFAULT 'asset',  -- asset(자산) | liability(부채)
  memo        TEXT,
  sort_order  INTEGER DEFAULT 0,
  created_at  REAL,
  updated_at  REAL
);

-- 전체 순자산 일별 스냅샷
CREATE TABLE IF NOT EXISTS networth_snapshots (
  date            TEXT PRIMARY KEY,          -- YYYY-MM-DD
  total_asset     REAL,                      -- 자산 합계(증권 포함)
  total_liability REAL,                      -- 부채 합계
  net_worth       REAL,                      -- 순자산 = 자산 - 부채
  securities      REAL,                      -- 그 중 증권 기말자산(자동 포함분)
  created_at      REAL
);

-- 개별 자산/부채 일별 스냅샷 (증권 포함, 항목별 추이)
CREATE TABLE IF NOT EXISTS asset_item_snapshots (
  date        TEXT NOT NULL,
  name        TEXT NOT NULL,
  kind        TEXT,                          -- asset | liability
  amount      REAL,
  created_at  REAL,
  PRIMARY KEY (date, name)
);
CREATE INDEX IF NOT EXISTS idx_networth_date ON networth_snapshots(date);
CREATE INDEX IF NOT EXISTS idx_asset_item_date ON asset_item_snapshots(date);
