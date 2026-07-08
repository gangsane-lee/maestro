# 뉴스 브리핑 (`/news`)

## 목적
키워드별로 지정한 요일·시각에 Google News 검색 RSS에서 주요 기사 TOP N(제목+링크)을 자동 수집하고, 알림이 켜진 키워드는 전용 텔레그램 봇으로 발송한다. 주식 공부·시황 파악용 개인 브리핑 도구. LLM을 쓰지 않는 직접 수집 경로라 에이전트 파이프라인과 독립적이며 비용이 0이다.

## 화면 / 주요 기능
- 상단: 제목 "뉴스 브리핑" + `⚡ 전체 수집` 버튼(활성 워치 일괄 즉시 수집).
- 등록 카드: 키워드 입력(Enter 등록), `DayPicker`(매일/월~일 토글, 빈 배열=매일), 실행 시각(time), TOP 건수(1~10 select), 텔레그램 발송 체크박스. 등록 직후 자동으로 1회 즉시 수집해 결과를 펼쳐 보여줌.
- 키워드 카드 목록: 카드별로 일정 배지(`scheduleText` — 매일/평일/주말/요일조합), TOP n, 알림 ON/OFF 토글, `지금 수집`/접기·펼치기/`수정`/`일시정지·재개`/`삭제`. 제목·배지 클릭 시 인라인 편집.
- 카드 하단: 다음 수집·마지막 수집 시각. 펼치면 `last_items`를 번호 목록(제목 링크 + 출처 + 발행일)으로 표시.
- 60초마다 `refresh()`로 목록 자동 갱신.

## 프런트엔드
- 파일: `frontend/src/pages/News.tsx` (주요 컴포넌트: `News` 기본 export, `DayPicker` 요일 칩, 헬퍼 `formatTs`/`scheduleText`)
- 상태/저장: 모두 컴포넌트 로컬 `useState`(watches, 편집·신규 폼 필드, expanded/fetching 등). **Context·localStorage 사용 없음** — 서버(`/api/news/watches`)가 단일 소스. `useEffect`로 마운트 시 + 60초 `setInterval`로 재조회.

## 호출 API
| 메서드 · 경로 | 용도 |
|---|---|
| GET `/api/news/watches` | 워치 목록 조회 (`listNewsWatches`) |
| POST `/api/news/watches` | 워치 생성 (`createNewsWatch`) |
| PATCH `/api/news/watches/{id}` | 키워드/시간/요일/limit/enabled/notify 수정 (`updateNewsWatch`) |
| DELETE `/api/news/watches/{id}` | 워치 삭제 (`deleteNewsWatch`) |
| POST `/api/news/watches/{id}/fetch` | 단건 즉시 수집(저장+알림) (`fetchNewsNow`) |
| POST `/api/news/watches/fetch-all` | 활성 워치 전체 즉시 수집 (`fetchAllNewsWatches`) |

(API 클라이언트: `frontend/src/api/client.ts`, 타입 `NewsWatch`/`NewsItem`)

## 백엔드 처리
- 라우터: `src/maestro/web/routes/news.py` (prefix `/api/news`)
- 핵심 함수/로직:
  - `create_watch`: `_TIME_RE`로 HH:MM 검증, `_valid_days`로 요일 정규화(0~6 중복 제거 정렬), `compute_next_news_run`으로 next_run 산출, keyword는 60자·limit_count는 1~10으로 클램프.
  - `update_watch`: `model_dump(exclude_unset=True)`로 부분 갱신. time/days 변경 또는 enabled 재활성화 시 `next_run_at` 재계산.
  - `fetch_now` / `fetch_all_watches`: 모두 `run_news_watch()` 호출(저장+알림). fetch-all은 enabled 워치만 순회하며 워치별 수집 건수/에러 반환.
- 스케줄러(`src/maestro/web/scheduler.py`):
  - `compute_next_news_run(time_str, days, after)`: `days`(월=0..일=6) 중 가장 가까운 미래 HH:MM. days 비면 매일. 최대 8일 탐색, 잘못된 입력이면 None.
  - `run_news_watch(watch, storage)`: `fetch_google_news(keyword, limit)`로 수집 → `update_news_watch`로 `last_items`+`last_run_at` 저장 → notify_telegram이면 `format_briefing_text` HTML을 **뉴스 전용 봇**으로 전송.
  - `scheduler_loop`: 30초 폴링. `due_news_watches(now)`(enabled·next_run_at<=now)를 돌며 먼저 next_run을 갱신(중복 트리거 방지) 후 `_spawn`으로 fire-and-forget 실행.
- 수집 소스(`src/maestro/core/news.py`):
  - `fetch_google_news(keyword, limit)`: `https://news.google.com/rss/search?q={kw}%20when:2d&hl=ko&gl=KR` RSS를 받아 `_parse_rss`로 파싱. 서버측 `when:2d` + 응답 `pubDate` 48시간 컷(`MAX_AGE_HOURS=48`) 이중 적용. 제목 "기사 - 언론사" 분리, published_ts 기준 최신순 limit건.
  - `format_briefing_text(keyword, items)`: 텔레그램용 HTML — 한 줄당 `번호. 제목 (LINK)` 형식(`LINK`는 하이퍼링크). 길이 제한 없이 발송단에서 4096자 자동 분할.
- 텔레그램 발송(`src/maestro/telegram/bot.py`):
  - `send_notification(text, token=, parse_mode=)`: 봇 폴링과 무관한 1건 전송. `run_news_watch`가 `TELEGRAM_NEWS_BOT_TOKEN`(미설정 시 기본 `TELEGRAM_BOT_TOKEN` 폴백)을 넘겨 소통용 봇과 채널 분리. `parse_mode="HTML"`. chat_id 미지정 시 `TELEGRAM_NOTIFY_CHAT_ID` → 허용 사용자 첫 번째 순으로 결정. 내부 `send_telegram_chunks`가 4096자 분할 전송.
- DB 테이블 / 저장: `news_watches`(v6, `src/maestro/core/storage.py`). 컬럼: id, keyword, time, enabled, notify_telegram, last_run_at, next_run_at, last_items(JSON), created_at, days(JSON), limit_count, bot_ids(JSON, v24), sort_order(v25, 키워드 ▲▼ 순서). `last_items`/`days`/`bot_ids`는 JSON 직렬화. `list_news_watches`는 `ORDER BY sort_order, id`. 순서 변경: `POST /api/news/watches/reorder {ids}` → `reorder_news_watches`.

## 데이터 흐름
1. 사용자가 등록 카드에서 키워드+요일+시각+TOP+알림 입력 → POST `/api/news/watches`.
2. 백엔드가 검증·정규화 후 `compute_next_news_run`으로 next_run 산출 → `news_watches`에 INSERT.
3. 프런트는 생성 직후 POST `.../{id}/fetch`로 즉시 1회 수집 → 결과 카드 펼침.
4. 이후 `scheduler_loop`가 30초 폴링으로 due 워치를 찾아 `run_news_watch` 실행 → RSS 수집 → `last_items` 저장 → 전용 봇 발송.
5. 프런트는 60초 폴링으로 목록을 재조회해 다음/마지막 수집 시각과 last_items를 갱신.

## 주의사항 / 알려진 이슈
- next_run은 "먼저 갱신 후 실행" 순서라 수집이 오래 걸려도 중복 트리거가 없다.
- `update_watch`에서 enabled를 False로 끄는 변경은 next_run 재계산 조건(`fields.get("enabled")`)에 안 걸려 기존 next_run이 남지만, `due_news_watches`가 `enabled=1`만 조회하므로 실행되지 않는다.
- 48시간 컷(`MAX_AGE_HOURS`)과 `when:2d` 때문에 오래된 기사는 빠지며, 활동이 적은 키워드는 빈 결과가 나올 수 있다. items가 비면 텔레그램 발송도 생략된다(`if ... and items`).
- limit_count는 1~10으로 클램프된다(그 이상 불가).
- 텔레그램 토큰/대상이 없으면 `send_notification`이 조용히 False를 반환(수집·저장은 정상).
- Google News RSS 비공식 사용 — 구조 변경·차단 시 `_fetch_rss`/`_parse_rss`가 경고 로그 남기고 빈 리스트 반환(앱은 죽지 않음).
