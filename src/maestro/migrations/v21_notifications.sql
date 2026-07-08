-- 전역 알림 로그 — 정기 스냅샷·뉴스 수집·채팅·메모리북 등 작업 알림을 적재.
-- 히스토리 '알림함' 탭에서 조회하고, Admin '알림 설정'에서 카테고리별 on/off.
CREATE TABLE IF NOT EXISTS notifications (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    category   TEXT NOT NULL,           -- snapshot|news|chat|memorybook|schedule|breaking
    title      TEXT NOT NULL,
    message    TEXT DEFAULT '',
    ref        TEXT DEFAULT '',         -- 연관 식별자(mission_id/watch_id 등, 문자열)
    read       INTEGER DEFAULT 0,
    created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notif_created ON notifications(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notif_cat ON notifications(category, created_at DESC);
