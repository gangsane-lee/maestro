# 뉴스룸 (`/news-feed`)

## 목적
Google News 토픽(섹션) 피드를 카테고리별로 보여주는 읽기 전용 뉴스 리더. **주요(related)** 카테고리는 내 보유 종목과 뉴스 브리핑에 등록한 키워드를 기준으로 개인화 수집하고, 각 기사에 매칭된 종목·키워드를 해시태그로 달아 우측 컬럼에서 필터링할 수 있게 한다. 뉴스 브리핑(`/news`)과 달리 저장·텔레그램 발송이 없는 실시간 열람용이다.

## 화면 / 주요 기능
- 상단: 제목 "📰 뉴스룸" + 최근 갱신 시각(`hhmm`) + `🔄 수동 뉴스 서칭` 버튼(현재 카테고리 강제 재수집, 캐시 무시).
- 카테고리 탭 5종: 주요(related)/속보(breaking)/경제(economy)/사회(society)/세계(world).
- 기사 리스트: 카드형, 제목·출처·상대 발행시각(`timeAgo`). related일 때는 항목에 `#태그` 칩 표시.
- 우측 필터 컬럼(related이고 태그가 있을 때만): "전체(n)" + 종목·키워드별 `#태그(건수)` 버튼. 선택 시 해당 태그 포함 기사만 표시(`activeTag`).
- 자동 갱신: 카테고리 전환 시 캐시 허용 로드. 다음 정각/30분 경계에 맞춰 백그라운드 강제 재수집 후 30분(`REFRESH_MS`) 간격 반복. 탭이 숨겨져 있으면(`document.hidden`) 생략, 다시 보일 때 재로드.

## 프런트엔드
- 파일: `frontend/src/pages/NewsFeed.tsx` (주요 컴포넌트: `NewsFeed` 기본 export, 헬퍼 `timeAgo`/`hhmm`, 카테고리 상수 `CATS`)
- 상태/저장: 모두 로컬 `useState`(cat, items, tags, activeTag, loading, error, updatedAt) + `catRef`(인터벌 클로저용 최신 카테고리). **Context·localStorage 사용 없음**. 캐시는 서버 측에 있고 프런트는 단순 호출.

## 호출 API
| 메서드 · 경로 | 용도 |
|---|---|
| GET `/api/news/feed?category={c}` | 카테고리 피드 조회 (`getNewsFeed`, 10분 캐시) |
| GET `/api/news/feed?category={c}&refresh=1` | 캐시 무시 강제 재수집 (수동 서칭·30분 자동 갱신) |

응답: `{ category, items: NewsItem[], tags: string[] }`. `NewsItem`에는 related일 때 `tags`(매칭 검색어 배열)가 부착된다.

## 백엔드 처리
- 라우터: `src/maestro/web/routes/news.py` (prefix `/api/news`, 엔드포인트 `GET /feed`)
- 핵심 함수/로직:
  - `news_feed(category, limit=20, refresh=False)`: 모듈 전역 `_feed_cache`(카테고리별 `(ts, result)`)를 사용. `refresh=False`이고 600초(10분) 이내 캐시가 있으면 그대로 반환.
  - 카테고리→토픽 매핑 `_TOPIC_MAP`: breaking/headline→headline, economy→business, society→nation, world→world. related는 별도 처리.
  - related: `_related_queries(storage)`로 검색어 목록 생성(등록 뉴스 키워드 + 보유 종목 이름, 순서 보존·중복 제거) → 상위 8개만 사용. 각 검색어로 `fetch_google_news(q, 6)`를 `asyncio.gather`(`return_exceptions=True`) 병렬 수집. 같은 link는 병합하며 매칭 검색어를 `tags`에 누적(중복 종목/키워드가 한 기사에 여러 태그). published_ts 최신순 limit건 정렬. 결과가 실제로 있는 태그만 원래 검색어 순서로 `tags` 반환.
  - 그 외 카테고리: `fetch_google_topic(_TOPIC_MAP.get(...), limit)`.
- 수집 소스(`src/maestro/core/news.py`):
  - `fetch_google_topic(topic, limit)`: `_TOPIC_URLS`(headline/business/nation/world/technology) 토픽 RSS를 받아 `_parse_rss(..., apply_cutoff=False)`. **헤드라인 섹션은 48시간 컷을 적용하지 않음**(항상 비교적 최신이라 빈 결과 방지). published_ts 최신순.
  - `fetch_google_news(keyword, limit)`: related에서 사용. 검색 RSS(`when:2d`) + 48시간(`MAX_AGE_HOURS=48`) 컷 적용. `_parse_rss`가 "제목 - 언론사" 분리, title/link 없으면 스킵.
  - `_related_queries`는 `routes/portfolio._current_holdings`를 늦은 import로 호출(실패해도 try/except로 무시).
- DB 테이블 / 저장: **없음(읽기 전용)**. 캐시는 메모리(`_feed_cache`) 한정. related 검색어 산출에 `news_watches`(키워드)와 포트폴리오 보유종목을 참조만 한다.

## 데이터 흐름
1. 사용자가 카테고리 탭 선택 → GET `/api/news/feed?category=...`(캐시 허용).
2. 백엔드: 캐시 히트면 즉시 반환, 아니면 토픽/related 수집 후 캐시에 저장하고 반환.
3. related인 경우: 키워드+보유종목 → 병렬 `fetch_google_news` → link 병합·태그 누적 → 최신순 정렬 → items+tags 반환.
4. 프런트: items 렌더, related+tags면 우측 필터 컬럼 노출. 태그 클릭 시 클라이언트에서 `it.tags`로 필터링.
5. 30분 경계마다(탭 활성 시) `refresh=1`로 강제 재수집 → 캐시 갱신·화면 갱신.

## 주의사항 / 알려진 이슈
- related의 48시간 컷 vs 토픽의 무컷오프 차이 — related는 최근 2일 기사만, 다른 탭은 헤드라인 섹션 최신만 노출된다.
- related 검색어는 최대 8개로 제한되며 검색어당 6건만 수집하므로, 종목·키워드가 많으면 일부는 피드에 반영되지 않는다.
- 보유 종목이 없고 등록 키워드도 없으면 related는 빈 화면(안내 문구 표시) + 우측 필터 컬럼 미노출.
- `_feed_cache`는 프로세스 메모리라 백엔드 재시작 시 초기화되고, 워커가 여러 개면 캐시가 공유되지 않는다.
- 태그 필터링은 서버가 아닌 클라이언트(`items.filter`)에서 수행 — 캐시된 items 범위 내에서만 동작.
- Google News RSS 비공식 사용 — 구조 변경·차단 시 `_fetch_rss`/`_parse_rss`가 경고 로그를 남기고 빈 리스트를 반환한다(앱 정상 동작 유지).
