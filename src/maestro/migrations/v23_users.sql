-- Migration v23: 사용자 계정 (로그인 + ADMIN 유저 관리)
-- 로컬 단일 사용자 관리용 — password는 관리 그리드에서 표시/편집하므로 평문 저장.
-- fixed=1 계정(기본 sa)은 수정/삭제 불가(라우트에서 차단). 롤백: DROP TABLE users.

CREATE TABLE IF NOT EXISTS users (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    username    TEXT UNIQUE NOT NULL,
    password    TEXT NOT NULL,
    is_admin    INTEGER NOT NULL DEFAULT 0,
    note        TEXT NOT NULL DEFAULT '',
    active      INTEGER NOT NULL DEFAULT 1,
    fixed       INTEGER NOT NULL DEFAULT 0,
    created_at  REAL NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);

INSERT OR IGNORE INTO users (username, password, is_admin, note, active, fixed, created_at)
VALUES ('sa', '0000', 1, '관리자계정', 1, 1, 0);
