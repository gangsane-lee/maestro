-- v26: users.nickname — header/account-menu display name (self-service editable).
-- Rollback: ALTER TABLE users DROP COLUMN nickname;  (SQLite >= 3.35)
-- ASCII-only comments on purpose (v23 Korean seed text was mojibake'd once).

ALTER TABLE users ADD COLUMN nickname TEXT NOT NULL DEFAULT '';
