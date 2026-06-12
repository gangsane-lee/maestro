-- Migration v13: 일별 자산 스냅샷 (자산 추이 그래프·테이블용)
-- 매일 00:00 스케줄러가 1행 upsert. 모든 금액은 원화(KRW) 환산 기준.
-- 롤백(SQLite 3.35+): DROP TABLE asset_snapshots

CREATE TABLE IF NOT EXISTS asset_snapshots (
    date            TEXT PRIMARY KEY,   -- YYYY-MM-DD (하루 1행)
    total_asset     REAL NOT NULL DEFAULT 0,  -- 기말자산 (평가금액 + 예수금, 원화)
    eval_amount     REAL NOT NULL DEFAULT 0,  -- 보유 평가금액 (원화)
    purchase_amount REAL NOT NULL DEFAULT 0,  -- 총매입금액 (원화)
    eval_pnl        REAL NOT NULL DEFAULT 0,  -- 평가손익 (원화, 미실현)
    realized_pnl    REAL NOT NULL DEFAULT 0,  -- 매매손익 (원화, 실현 — trades 기반, 없으면 0)
    pnl_rate        REAL NOT NULL DEFAULT 0,  -- 수익률 (%) = eval_pnl / purchase * 100
    cash_deposit    REAL NOT NULL DEFAULT 0,  -- 예수금 (원화 환산)
    usd_krw         REAL NOT NULL DEFAULT 0,  -- 기록 시점 환율
    created_at      REAL NOT NULL
);
