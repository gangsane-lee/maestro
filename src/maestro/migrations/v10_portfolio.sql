-- Migration v10: 포트폴리오 (보유종목 스냅샷 + 거래내역)
-- holdings_snapshot: KIS OpenAPI 잔고 조회 결과를 시점 스냅샷으로 저장 (KR/US 통합)
-- trades: 체결 내역 (KIS inquire-daily-ccld + 사용자 수기 입력)
-- 롤백(SQLite 3.35+): DROP TABLE trades; DROP TABLE holdings_snapshot

CREATE TABLE IF NOT EXISTS holdings_snapshot (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol        TEXT    NOT NULL,
    name          TEXT,
    market        TEXT    NOT NULL CHECK(market IN ('KR', 'US')),
    quantity      INTEGER NOT NULL DEFAULT 0,
    avg_price     REAL    NOT NULL DEFAULT 0,     -- 매입 단가 (KR: 원, US: 원화 환산)
    current_price REAL    NOT NULL DEFAULT 0,     -- 현재가 (KR: 원, US: USD)
    eval_amount   REAL    NOT NULL DEFAULT 0,     -- 평가금액 (원화)
    eval_pnl      REAL    NOT NULL DEFAULT 0,     -- 평가손익 (원화)
    pnl_rate      REAL    NOT NULL DEFAULT 0,     -- 수익률 (%)
    snapped_at    REAL    NOT NULL                -- Unix epoch (strftime('%s','now'))
);

CREATE INDEX IF NOT EXISTS idx_holdings_snap ON holdings_snapshot(snapped_at DESC);
CREATE INDEX IF NOT EXISTS idx_holdings_symbol ON holdings_snapshot(symbol, snapped_at DESC);

CREATE TABLE IF NOT EXISTS trades (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol     TEXT    NOT NULL,
    name       TEXT,
    market     TEXT    NOT NULL,
    side       TEXT    NOT NULL CHECK(side IN ('BUY', 'SELL')),
    quantity   INTEGER NOT NULL DEFAULT 0,
    price      REAL    NOT NULL DEFAULT 0,    -- 체결 단가
    amount     REAL    NOT NULL DEFAULT 0,    -- 체결 금액
    traded_at  TEXT,                          -- ISO-8601 or KIS yyyyMMdd
    memo       TEXT,
    created_at REAL    NOT NULL               -- Unix epoch (삽입 시각)
);

CREATE INDEX IF NOT EXISTS idx_trades_symbol ON trades(symbol, traded_at DESC);
CREATE INDEX IF NOT EXISTS idx_trades_at ON trades(traded_at DESC);

-- ─────────────────────────────────────────────
-- 초기 시드 데이터 (보유종목 스냅샷 — 2026-06-12 기준)
-- eval_amount = quantity * avg_price + eval_pnl (원화 기준)
-- ─────────────────────────────────────────────
INSERT OR IGNORE INTO holdings_snapshot
    (symbol, name, market, quantity, avg_price, current_price, eval_amount, eval_pnl, pnl_rate, snapped_at)
VALUES
    -- KR ─────────────────────────────────────
    ('0193T0.KS', 'KODEX SK하이닉스단일종목레버리지', 'KR',
     4300, 28153, 23920, 102856000, -18201900, -15.04,
     CAST(strftime('%s', 'now') AS REAL)),

    ('020150.KS', '롯데에너지머티리얼즈', 'KR',
     284, 69600, 56300, 15989200, -3777200, -19.11,
     CAST(strftime('%s', 'now') AS REAL)),

    -- US ─────────────────────────────────────
    ('SOXL', '디렉시온 반도체 3배 ETF', 'US',
     209, 155604, 227.1, 72477194, 39955958, 122.86,
     CAST(strftime('%s', 'now') AS REAL)),

    ('TSLL', '디렉시온 테슬라 2배 ETF', 'US',
     700, 25921, 13.24, 14151980, -3992720, -22.00,
     CAST(strftime('%s', 'now') AS REAL)),

    ('MUU', '디렉시온 마이크로론 테크놀로지 2배 ETF', 'US',
     85, 1201093, 839.5, 109157591, 7064686, 6.91,
     CAST(strftime('%s', 'now') AS REAL)),

    ('MVLL', '그래닛셰어즈 MRVL 데일리 2배 ETF', 'US',
     150, 319078, 158.26, 36249421, -11612279, -24.26,
     CAST(strftime('%s', 'now') AS REAL));
