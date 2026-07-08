-- Migration v24: 뉴스 봇 계정(news_bots) + 워치별 봇 선택(news_watches.bot_ids)
-- 뉴스 브리핑을 보낼 텔레그램 봇을 admin에서 관리하고(이름 SAN/RIM 등), 키워드(워치)마다
-- 어떤 봇으로 받을지 선택한다. 토큰은 비밀이므로 이 파일에 넣지 않고, 최초 1회
-- main.py 시드가 .env(TELEGRAM_NEWS_BOT_TOKEN)에서 채운다. 이후엔 admin이 단일 소스.
-- 롤백: DROP TABLE news_bots / news_watches.bot_ids 컬럼 제거(SQLite는 테이블 재생성 필요).

CREATE TABLE IF NOT EXISTS news_bots (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT    NOT NULL,                 -- 표시명 (SAN, RIM …)
    token       TEXT    NOT NULL,                 -- 텔레그램 봇 토큰
    chat_id     TEXT    NOT NULL DEFAULT '',      -- 수신 chat_id (빈값=허용 사용자 폴백)
    enabled     INTEGER NOT NULL DEFAULT 1,
    note        TEXT    NOT NULL DEFAULT '',
    created_at  REAL    NOT NULL DEFAULT 0
);

-- 워치별 발송 봇 선택 — JSON 배열 [bot_id, …]. '[]'(빈 배열) = 활성 봇 전체로 발송.
ALTER TABLE news_watches ADD COLUMN bot_ids TEXT NOT NULL DEFAULT '[]';
