-- v15: 보유종목 일별 스냅샷 (날짜×종목별 평가/손익 추이)
-- asset_snapshots(기말 총자산)와 별개로 종목 단위 시계열을 보관해
-- 데이터 탭에서 종목별 추이 차트/그리드, 편집·삭제를 지원한다.
CREATE TABLE IF NOT EXISTS holding_snapshots (
  date            TEXT NOT NULL,            -- YYYY-MM-DD
  symbol          TEXT NOT NULL,
  name            TEXT,
  market          TEXT,                     -- KR / US
  quantity        REAL,
  avg_price       REAL,                     -- 종목 통화 기준
  current_price   REAL,                     -- 종목 통화 기준
  eval_amount_krw REAL,                     -- 원화 환산 평가금액
  eval_pnl_krw    REAL,                     -- 원화 환산 평가손익
  pnl_rate        REAL,                     -- 수익률(%)
  created_at      REAL,
  PRIMARY KEY (date, symbol)
);
CREATE INDEX IF NOT EXISTS idx_holding_snap_date ON holding_snapshots(date);
CREATE INDEX IF NOT EXISTS idx_holding_snap_symbol ON holding_snapshots(symbol);
