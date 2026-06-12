-- Migration v11: 앱 설정 키-값 저장소 (주식 현황 잠금 비밀번호 해시 등)
-- 비밀번호는 평문이 아닌 PBKDF2-HMAC-SHA256 해시로만 저장된다.
-- 롤백(SQLite 3.35+): DROP TABLE app_settings

CREATE TABLE IF NOT EXISTS app_settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at REAL NOT NULL
);
