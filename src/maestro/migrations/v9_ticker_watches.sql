-- Migration v9: 관심종목 시세 워치 (대시보드 위젯)
-- symbol: yfinance 형식 (KR 종목은 '005930.KS'/'.KQ', US는 'AAPL', 코인은 'BTC-USD')
-- 롤백(SQLite 3.35+): DROP TABLE ticker_watches

CREATE TABLE IF NOT EXISTS ticker_watches (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol     TEXT    NOT NULL UNIQUE,
    label      TEXT,                -- 표시 이름 (조회 시 자동 채움, 사용자 수정 가능)
    created_at REAL    NOT NULL
);
