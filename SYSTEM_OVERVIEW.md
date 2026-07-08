# SYSTEM_OVERVIEW.md — MAESTRO 단일 핸드오프 문서

> **다음 Claude Code 세션은 이 파일 하나로 시스템 전체를 파악한다.**
> 작성 기준: 2026-07-09 (Phase 0~5 완료 + 모바일 대응/Tailscale 원격 접속 + 성능 최적화까지 반영된 현재 상태 스냅샷)
> 함께 보는 문서: [`CLAUDE.md`](./CLAUDE.md)(작업 규칙) · [`PHASE_HISTORY.md`](./PHASE_HISTORY.md)(변경 이력)
> ⚠️ 구 아키텍처 문서(`ARCHITECTURE*.md`)는 `docs/archive/`로 이동됨 — 역사 참고용. 현재 상태는 본 문서가 정본.
> ⚠️ 이 문서는 공개 저장소에 올라간다 — **시크릿 값은 절대 기재 금지 (키 이름만)**.

---

## 1. 시스템 한 줄 요약

**MAESTRO** (Multi-Agent Execution, Synthesis & Task Routing Orchestrator, 구 AgentTower)
— 자연어 미션을 28종 LLM 에이전트(라우터 1 + 오케스트레이터 4 + 워커 23)로 자동 분해·실행하는 개인용 웹앱.
입력 경로 3개(웹 UI · 텔레그램 봇 · 예약 스케줄러) + 부가 기능(증권 대시보드 · 자산 관리 · 뉴스 브리핑 · 메모리북 · 계정 사용량).

| 항목 | 값 |
|---|---|
| 위치 | `C:\Users\kanz9\Desktop\code\maestro` |
| 스택 | FastAPI(백엔드) + React 18/Vite/DevExtreme(프런트) + SQLite(마이그레이션 러너 내장) |
| LLM | claude-agent-sdk, **MAX 계정 CLI 인증**(API 키 금지). `LLM_PROVIDER=internal`이면 사내 OpenAI 호환 API(`core/internal_llm.py`) |
| 실행 | 바탕화면 "MAESTRO Web"(Edge 앱 모드, `launcher/`) 또는 `.\run.ps1`. 백엔드는 작업 스케줄러 상시 서비스(§9). **모바일은 Tailscale 경유 원격 접속**(§9) |
| CLI | `poetry run maestro`(REPL) / `maestro-web`(서버) / `maestro-telegram`(봇 독립 실행) — pyproject `[project.scripts]` |
| 설정 | `config/master.env` 단일 소스 + `core/config.py` getter (코드에서 `os.getenv` 직접 호출 금지) |
| 데이터 | `WORKSPACE_DIR`/`DATA_DIR`(master.env) — dev 기본 `./workspace/`, `./data/missions.db` |
| git | master 브랜치, 커밋 5개. 대량 변경이 미커밋 상태로 진행되는 경우 많음 — 커밋은 사용자 결정 |

---

## 2. 아키텍처 — 하이브리드 2계층 위임

```
입력: [UI 탭] [텔레그램 봇] [예약 스케줄러]  →  POST /api/missions (source=web|telegram|schedule|cli)
                                                      │
        routes/missions.py ── 프로젝트 메모리 주입(같은 working_dir 최근 성공 요약)
                                                      │
        mission_runner ── Semaphore(config.max_concurrent_missions()) · trace_id 발급
                          · running/waiting 대기열 추적 · 검색 부하(search_load) 상한
                                                      │
        Commander (실행 엔진, commander/commander.py)
          ├─ fast path: router.classify가 ≤60자 정보질의 판정 → general 직접 (파서·요약 생략)
          └─ 그 외: parser가 mission_router 에이전트 spawn → route JSON
                    ├─ standard → plan의 워커 1~2개 순차 페이즈로 직접 실행
                    └─ complex  → 오케스트레이터 1태스크 위임 → TaskGraph JSON 반환
                                  → dag.build_sub_phases로 sub-phase 확장 (graph_updated)
                    (parser_cache: LRU 64 + TTL 30분, 키는 extract_request(맥락 제거) 후 원문)
                    (JSON 파싱 실패/무효 plan → _fallback_graph: general_orch 단일 위임)
                                                      │
        emitter → InProcessMessageBus(미션별) → ws_forwarder → WS 클라이언트
                                                      │
        완료: DB 저장(trace/span/parent/started_at) → report 저장 → (옵션) OTel export
```

- risk_manager REJECTED 시 strategy→backtester→risk 재실행 1회(`_build_risk_repair_phases` — commander.py 내부, 별도 파일 아님), critical 실패 시 adaptive replan 1회.
- 에이전트 간 컨텍스트 자동 전달: `src/maestro/data/context_routes.json`이 1차 소스, 파싱 실패 시 `context_bus.py`의 `_FALLBACK_MAP` (코드 수정 없이 라우팅 추가 가능).
- 요약: 결과 1개면 LLM 생략(본문 truncate), 2개 이상이면 Haiku — `save_report.summarize_mission`.
- 모델 결정: 역할별 `core/claude.py`의 `MODEL_MAP`(기본 `claude-opus-4-8`) 또는 미션별 model_override. effort(balanced~ultracode)는 모델 승격 없이 max_turns 배수만 조절.

---

## 3. 에이전트 28종 (`src/maestro/agents/registry.py`, MAESTRO_REDESIGN_v3)

**mission_router**(분류 전담, max_turns 3)가 모든 비-fast 미션을 standard(워커 직접 배정) / complex(오케스트레이터 위임)로 판정. fast-path(≤60자 정보질의)는 `router.classify` 규칙만으로 general 직행(LLM 분류 생략).

| 카테고리 | 오케스트레이터 | 워커 |
|---|---|---|
| (라우팅) | mission_router | — (route JSON 반환만) |
| 일반 general | general_orch | general, researcher, writer, data_analyst(파일 EDA), domain_expert(전 분야 적응형), decision_planner(비교/결정/계획) |
| 코딩 dev | dev_orch | backend, frontend*, database, devops*, tester*, code_reviewer*, docs_writer* |
| 주식 invest | invest_orch | market_data, strategy, backtester, risk_manager(승인 게이트), equity_analyst(펀더멘털), technical_analyst(차트), reporter* |
| 자산관리 wealth | wealth_orch | portfolio_manager, budget_planner, tax_advisor* (+market_data·reporter 차용) |

- `*` = **critical: false** — 실패해도 파이프라인 계속. 현재 7종: frontend, devops, tester, code_reviewer, docs_writer, reporter, tax_advisor.
- `AgentConfig`(agents/base.py)에는 모델 필드가 없음 — 모델은 `core/claude.py`의 `MODEL_MAP`이 결정하고, ADMIN 화면의 개별 오버라이드는 `core/agent_settings.py`가 MODEL_MAP/레지스트리에 반영.
- 에이전트 비활성화: `core/agent_disable.py` — **LOCKED**(mission_router · 오케스트레이터 4종 · general · risk_manager)는 비활성 불가. `app_settings`에 영속.
- 새 에이전트 추가 절차: registry 등록 → `core/claude.py` MODEL_MAP → `src/maestro/data/context_routes.json` → frontend `AgentVillage.tsx`의 AGENT_META. **commander 코드는 무수정.**

---

## 4. 백엔드 파일 인벤토리 (`src/maestro/`)

### commander/ — 미션 분해·실행

| 파일 | 책임 |
|---|---|
| commander.py | Tier-1 실행 엔진. fast-path/일반 분기, phase 단위 병렬·순차 실행, sub-phase 확장, 컨텍스트 주입, risk 재실행·adaptive replan, 요약·리포트 저장 |
| parser.py | MissionParser: 자연어 → TaskGraph. mission_router 에이전트에 라우팅 위임, 실패 시 `_fallback_graph`(general_orch 위임) |
| parser_cache.py | (mission, model) 키 TaskGraph LRU+TTL 캐시(64개/1800초), deepcopy 격리, 싱글톤 `get_global_parser_cache()` |
| router.py | 규칙 기반 FastPathRouter(LLM 없음). fast 조건: ≤60자 + 도메인 키워드 없음 + 정보성 질의 패턴 |
| dag.py | `build_sub_phases`: 오케스트레이터 task_graph JSON → Task 리스트(무효 agent는 general 폴백, parent_task_id 기록) |
| context_bus.py | AUTO_CONTEXT_MAP 로드(`data/context_routes.json` → `_FALLBACK_MAP`), INVEST_AGENTS/ORCHESTRATORS 상수 |
| emitter.py | EventEmitter — Bus 단일 publish 경로 (legacy on_event 없음) |
| save_report.py | `workspace/missions/{ts}_{slug}.md` 저장 + summarize_mission(1개면 LLM 생략, 멀티는 Haiku) |

### core/ — 계약·어댑터·저장

| 파일 | 책임 |
|---|---|
| protocols.py | 최하위 계약: AgentInput/Output, AgentProtocol/MessageBus/Span Protocol, Event 타입 |
| bus.py | InProcessMessageBus(asyncio pub/sub, 핸들러 예외 swallow) + **TOPIC_* 13종**(§6) + 전역 default_bus |
| telemetry.py | trace_id/span_id ContextVar + structlog 통합 (bind_context, new_trace_id/new_span_id) |
| models.py | Task, TaskGraph(phases DAG), AgentResult, MissionResult, MissionContext |
| storage.py | SQLite(aiosqlite) MissionStorage — 미션/결과/설정/포트폴리오/스터디 등 전체 CRUD. `_DDL`은 v1 스키마 고정 |
| claude.py | ClaudeClient: LLM_PROVIDER 분기(claude_cli SDK subprocess / internal HTTP), MODEL_MAP, 전역 서브프로세스 세마포어(MAX_CONCURRENT_AGENTS), RunOptions, 비용 추적, spawn 3회 재시도 |
| internal_llm.py | 사내 LLM 어댑터(OpenAI 호환) — 도구 없음·비스트리밍·cost 0 |
| claude_usage.py | MAX 구독 사용량: `~/.claude/.credentials.json` OAuth로 oauth/usage 조회, 90초 캐시, 429 쿨다운 |
| config.py | `config/master.env` 로더 + 전 연결정보 getter (lazy·멱등, 프로세스 env 우선) |
| news.py | Google News RSS(키 불필요) — 키워드 최근 2일 TOP N + 카테고리 피드 |
| quotes.py | 관심종목 시세: 국장 토스 우선·yfinance 폴백, 시장별 이중 캐시 |
| toss_quotes.py | 토스 국장 현재가 배치 조회(인증 불필요) — 야후 심볼→A코드 |
| toss_client.py | 토스 Open API(OAuth2): 잔고/보유/체결. 자격증명 없으면 빈 결과 |
| kis_client.py | KIS OpenAPI(토큰 자동 갱신, 국내+해외). 자격증명 없으면 빈 결과 |
| broker.py | BrokerClient: 토스 우선 + KIS 폴백, 네거티브 캐시 |
| tickers.py | KR_NAMES: 국내 종목코드↔한글명 매핑 |
| otel_export.py | OTLP/HTTP JSON trace export — `OTEL_EXPORTER_OTLP_ENDPOINT` 설정 시에만 |
| context.py | build_agent_prompt(최소 컨텍스트 조립), summarize_result |
| retry.py | 지수 백오프 retry + CircuitBreaker(3-state) + 레지스트리 |
| activity.py | 실행 중 에이전트 전역 레지스트리(`GET /api/stats/active`) |
| agent_disable.py | 에이전트 비활성화(LOCKED 보호, app_settings 영속) |
| agent_settings.py | 에이전트별 모델·max_turns 오버라이드([복원→적용] 순으로 MODEL_MAP/레지스트리 갱신) |
| load.py | 검색 부하 카운터(메모리북 분석 in-flight) |
| study.py | 메모리칩 분석: 자유 메모 → 원자 지식(event/ticker/sector/concept) 분해·분류 |

### web/ — HTTP/WS 애플리케이션 계층

| 파일 | 책임 |
|---|---|
| main.py | 진입점. lifespan 순서: config.load → structlog → 디렉토리/DB → 클라이언트 DI(Claude/KIS/Broker/Storage) → 마이그레이션(initialize+run_pending)+고아 draft 정리 → 라우터 15종 init → 뉴스 봇 시드 → 스케줄러(30초) → 텔레그램 봇 + 메모리북 봇. GZip·캐시 정책 미들웨어, 정적 서빙 + SPA catch-all |
| mission_runner.py | mission_id/trace_id 발급, draft 삽입, telemetry 바인딩, 백그라운드 spawn. 세마포어 = `config.max_concurrent_missions()`, get_queue_state() |
| scheduler.py | 30초 폴링: due 예약 미션을 자기 HTTP API로 실행(source=schedule, WS 완료 대기 최대 2h, 텔레그램 요약) + due 뉴스 워치 실행(news_bots 발송) |
| ws.py | WebSocketManager(미션별 연결 set·broadcast) + 인메모리 이벤트 큐·task 레지스트리·5분 지연 cleanup |
| ws_forwarder.py | bus 이벤트 → 미션별 asyncio.Queue 포워딩 |
| schemas.py | Pydantic 입출력 스키마(MissionRequest/Detail/Trace, AgentSchema, StatsSchema 등) |
| routes/ | 라우터 15종 — §6 표 참조. `_utils.py`는 공용 헬퍼, `system.py`는 127.0.0.1 전용 |

### agents/ · telegram/ · migrations/ · main.py

| 파일 | 책임 |
|---|---|
| agents/registry.py | 에이전트 28종 AgentConfig 정의 (§3) |
| agents/base.py | AgentConfig dataclass + BaseAgent |
| agents/executor.py | 단일 에이전트 실행: 프롬프트 조립, activity 등록, ```json 구조화 출력 추출, 오케스트레이터 task_graph 미반환 시 1회 재시도 |
| telegram/bot.py | 미션 브리지 봇: 채팅별 맥락(`{DATA_DIR}/telegram_context.json`, TTL 48h·16항목), /start·/reset, 이미지 처리, TELEGRAM_ALLOWED_USERS allowlist, 4096자 분할 전송 |
| telegram/memorybook_bot.py | 메모리북 전용 봇: 텍스트/이미지 → 분석 → 미리보기 → [저장]/[철회]/[원복] 인라인 버튼, `/api/study/*` HTTP 경유. web lifespan에 배선 |
| migrations/runner.py | idempotent 러너: schema_migrations 버전 추적, `vN_*.sql` 오름차순 적용, duplicate column만 skip |
| main.py | CLI REPL(/mission /agent /history /cost /cd 등) |

---

## 5. DB (SQLite — 마이그레이션 v2~v27, 시작 시 자동 적용)

| 테이블 | 핵심 컬럼 | 도입 |
|---|---|---|
| missions | id, mission, success, total_cost, summary, trace_id(v2), source(v4: web/telegram/schedule/cli), working_dir(v5) | v1+ |
| agent_results | mission_id, task_id, agent, cost, duration_ms, trace_id/span_id/parent_task_id(v2), started_at(v3) | v1+ |
| scheduled_missions | schedule_type(daily/weekly/interval)+schedule_value(JSON), notify_telegram, next_run_at | v5 |
| news_watches | keyword, time, days(v7: [0..6] 월=0), limit_count(v8), last_items(JSON), bot_ids(v24: JSON 배열), sort_order(v25) | v6~v25 |
| ticker_watches | symbol(yfinance 형식, UNIQUE), label, sort_order(v12), sector(v22) | v9~v22 |
| holdings_snapshot / trades | 보유종목 스냅샷(market KR/US, eval/pnl 원화, purchase_fx v14: 매입환율) / 체결 내역(BUY/SELL) | v10, v14 |
| app_settings | key-value 저장소(비밀번호는 PBKDF2 해시, 에이전트 설정 등) | v11 |
| asset_snapshots | 일별 증권 기말자산 스냅샷(date PK, total_asset, eval_pnl, usd_krw 등) | v13 |
| holding_snapshots | 날짜×종목별 평가/손익 시계열(PK date,symbol) | v15 |
| assets / networth_snapshots / asset_item_snapshots | 사용자 자산·부채(kind, group_name v17, institution/horizon v18) / 순자산 일별 / 항목별 일별 | v16~v18 |
| study_notes / study_entries | 메모리북 원문 / 지식 단위(kind: event·ticker·sector·concept, importance, sentiment, tags, book v20) | v19~v20 |
| notifications | 전역 알림 로그(category: snapshot/news/chat/memorybook/schedule/breaking, read) | v21 |
| users | username(UNIQUE), password(평문 — 관리 그리드 표시용), is_admin, fixed(sa 계정 보호), nickname(v26) | v23, v26 |
| news_bots | 뉴스 발송 봇 계정(name, token, chat_id, enabled) — 토큰의 단일 소스는 admin(최초 1회만 .env 시드) | v24 |
| schema_migrations | 적용 버전 추적 | — |

- **v27(2026-07-09)**: 성능 인덱스 4종 — `agent_results(mission_id)`, `agent_results(started_at)`, `missions(started_at)`, `missions(working_dir, success)`.
- 규칙: 새 컬럼·테이블은 반드시 `migrations/vN_*.sql`로. `storage.py`의 `_DDL`은 **v1 스키마 고정** (건드리면 신규 DB에서 마이그레이션 충돌). 각 SQL 파일에 롤백 방법 주석 보유.

---

## 6. HTTP API + WS (라우터 15종 — ★ = 절대 불변 계약 8종)

| 라우터 (prefix) | 엔드포인트 |
|---|---|
| missions (/api/missions) | ★POST / · ★GET / · ★GET /{id} · GET /{id}/trace · ★DELETE /{id}/cancel · **WS /{id}/ws** |
| agents (/api/agents) | ★GET / · ★POST /{name}/run · GET·PUT /overrides(/{name}) · GET·PUT /disabled |
| stats (/api/stats) | ★GET / · GET /queue · GET /health · GET /active |
| usage (/api/usage) | ★GET / (미션 비용 + MAX 계정 한도) |
| schedules (/api/schedules) | GET·POST / · PATCH·DELETE /{id} · POST /{id}/run |
| news (/api/news) | watches CRUD + /reorder + /fetch-all + /{id}/fetch · GET /preview · bots CRUD + /{id}/test · GET /feed |
| quotes (/api/quotes) | GET / · GET /preview · watches POST·PATCH·DELETE + /reorder |
| portfolio (/api/portfolio) | GET /holdings·/history·/indices·/sentiment·/crypto-sentiment·/night-estimate·/balance·/trades·/search·/quote · deposit GET·POST · snapshot(s) POST·GET·PATCH·DELETE · holding-snapshots GET·PATCH·DELETE · snapshot-config GET·PUT · holdings POST·PATCH·DELETE |
| assets (/api/assets) | GET·POST / · PUT /reorder·/group-order·/securities-meta · PATCH·DELETE /{id} · snapshot(s)·item-snapshots·snapshot-config |
| market (/api/market) | GET /heatmap·/stock-heatmap·/investor-flows·/program-trades·/stock-signals·/earnings (KIS·yfinance, 30초~12시간 캐시) |
| study (/api/study) | POST /upload-image·/analyze·/notes·/company/synthesize · GET /entries·/books·/calendar·/index·/revisions · PATCH·DELETE /entries/{id} · POST /revisions/{note_id}/revert |
| notifications (/api/notifications) | GET / · GET /unread-count · POST /read · DELETE /{id} · GET·PUT /settings · GET /chat |
| system (/api/system, 127.0.0.1 전용) | POST /open-external·/open-path · GET /file |
| admin (/api/admin) | POST /verify·/change-password (PBKDF2) |
| users (/api/users) | GET·POST / · PATCH·DELETE /{id} · POST /login·/profile |

- 정적 서빙: `/assets`(frontend/dist, 1년 immutable) + `/dx`(테마 CSS, 1일) + SPA catch-all(`GET /{path}` → index.html, no-cache).
- **WS 이벤트 13종(불변)**: `parsing` `graph` `graph_updated` `phase_start` `agent_start` `agent_progress` `agent_done` `risk_retry` `replanned` `mission_done` `report_saved` `error` `cancelled` — `core/bus.py` TOPIC_* 상수와 1:1. mission_done 후 report_saved가 오므로 WS는 tail-drain 유지.

---

## 7. 부가 기능 동작 위치

| 기능 | 구현 위치 |
|---|---|
| 텔레그램 미션 (48h 맥락, source=telegram) | `telegram/bot.py` — web lifespan 폴링. /reset, allowlist, 이미지 첨부, 결과 분할 전송 |
| 메모리북 봇 | `telegram/memorybook_bot.py` — 메모→분석→미리보기→저장 버튼 흐름 |
| 뉴스 브리핑 (요일·시각·TOP N, 멀티 봇) | `core/news.py` + `web/scheduler.py` — 워치별 발송 봇 선택(news_bots, v24) |
| 예약 미션 (완료 시 텔레그램 요약) | `web/scheduler.py` 30초 폴링, 자기 자신 HTTP 호출(source=schedule) |
| 프로젝트 메모리 | `routes/missions.py` — 같은 working_dir 성공 요약 주입(탭 맥락 있으면 생략) |
| 계정 사용량 한도 (claude.ai와 동일 수치) | `core/claude_usage.py` — OAuth usage API, 캐시 |
| 증권 현황 (보유·잔고·지수·시장심리·히트맵) | `routes/portfolio.py`·`routes/market.py` + `core/{broker,kis_client,toss_client,quotes}.py` |
| 자산 관리 (순자산·영역·기관·현재/노후) | `routes/assets.py` + v16~v18 테이블. 일별 스냅샷은 스케줄러 |
| 메모리북(스터디북)·경제 캘린더 | `routes/study.py` + `core/study.py` — 지식 단위 누적, kind=event가 캘린더 소스 |
| 알림함 | `routes/notifications.py` + v21 — 카테고리별 on/off는 Admin |
| 로그인·유저 관리 | `routes/users.py` + v23 — 관리자(sa, fixed=1)는 전체 탭, 제한 계정은 대시보드·뉴스룸·경제 캘린더만(`lib/navConfig.ts` RESTRICTED_ALLOWED) |
| 실행 모드 4종 | auto(bypassPermissions)/auto_edit/plan/ask — Shift+Tab 순환, mc_last_settings 기억 |
| OTel export (선택) | `core/otel_export.py` — OTEL_EXPORTER_OTLP_ENDPOINT 설정 시에만 |

---

## 8. 프론트엔드 (`frontend/src/`)

### 페이지 13종 (pages/)

| 페이지 | 라우트 | 책임 |
|---|---|---|
| Dashboard | / | 랜딩 — 위젯·에이전트 보드·관심종목·주간 일정. viz/grid 구간은 lazy(RecentActivity) 분리 |
| MissionControl | /mission | 채팅(미션) 탭·터미널·파이프라인 패널. Shift+Tab 모드 전환, 완료 알림·차임 |
| Schedules | /schedules | 예약 미션 CRUD (실행은 백엔드 스케줄러) |
| News | /news | 뉴스 브리핑 키워드 워치 관리 (보유/관심 종목 배지, 봇 선택) |
| NewsFeed | /news-feed | 구글 뉴스 카테고리 피드 — '주요'는 보유종목·키워드 개인화 |
| EconCalendar | /calendar | 메모리북 kind=event 기반 월간 경제 캘린더 |
| Portfolio | /portfolio | 증권 현황 — 보유·잔고·지수·시장심리·히트맵·스냅샷 추이 |
| Assets | /assets | 자산 관리 — 순자산 대시보드·영역/기관/현재·노후 구성·스냅샷 |
| StudyBook | /memory | 메모리북 — 메모 기입·분석 미리보기·북(탭)별 지식 조회 |
| History | /history | 미션 이력(기본 최근 1개월) + 상세 팝업(TraceTimeline) + 알림함 |
| Agents | /agents | 에이전트 28종 팀 계층 구조도·상세 팝업 |
| Usage | /usage | 비용 현황 — 세션/주간 사용량 게이지·미션별 과금 |
| Admin | /admin | 서브탭: 탭 관리·에이전트·증권 데이터·알림·뉴스 봇·유저 관리 (is_admin 전용) |

### 컴포넌트 (components/ 26개 + dashboard/ 5개)

주요: `AgentVillage`(2D 오피스 — 위치 상태 모듈 레벨 영속), `TraceTimeline`(gantt/tree), `PortfolioTab`, `MarketTicker`/`MarketPulse`/`StockHeatmap`/`FearGreedGauge`/`EarningsCalendar`(시장 위젯), `MarkdownView`(highlight.js common 빌드 + React.memo), `LoginGate`/`UserMenu`(인증), `NotificationBell`/`ToastHost`/`AlertLog`(알림), `SearchPalette`, `UsageWidget`, `CompanyPopup`/`EventPopup`/`RelatedStudyNotes`/`StudyCalendar`(메모리북), `AgentStatusBar`, `EmptyState`/`ErrorBanner`/`LoadingOverlay`/`MarketBadge`/`SourceBadge`.
dashboard/: `Widgets`, `AgentStatusBoard`, `WatchFavorites`, `WeeklySchedule`, `MemoryBookDigest`(+lazy `RecentActivity`).

### Context 5종

| Context | 정의 위치 | 내용 |
|---|---|---|
| ThemeContext | App.tsx | 테마(다크/라이트)·밝기 |
| ActiveMissionsContext | App.tsx | 실행 중 미션 목록(헤더 표시) |
| MissionTabsContext | contexts/missions.tsx | 채팅 탭 세션(MAX_TABS=8)·mc_last_settings |
| MemoryBookContext | contexts/memorybook.tsx | 메모리북 분석 초안 상태 |
| NotificationsProvider | contexts/notifications.tsx | 알림 unread-count 경량 폴링 |

### lib/ 헬퍼

`storage.ts`(localStorage 단일 접근점 — 직접 getItem 금지) · `navConfig.ts`(NAV_MASTER 13탭·순서/표시 localStorage·권한 가드 canAccessPath) · `marketSessions.ts`(국장/미장 세션 시간표 KST) · `useIsMobile.ts`(아래) · `usePolling.ts`(마운트 1회+주기 실행, hidden 가드) · `dxTheme.ts`(DevExtreme 테마 런타임 전환) · `format.ts`(통화·손익 포맷, 한국식 빨강/파랑) · `date.ts` · `domains.ts`(에이전트 도메인 라벨·색 단일 소스) · `useEsc.ts` · `usePopover.ts` · `useWindowSizeGuard.ts`(Edge 앱 창 90~100% 제한) · `features/mission/useMissionDropdown.ts`(@에이전트 힌트).
`api/client.ts` — 전 API 타입 + fetch 래퍼 + WS 연결(자동 재연결).

### 모바일 대응 (2026-07-08 추가)

| 계층 | 구현 |
|---|---|
| JS 분기 | `lib/useIsMobile.ts` — `matchMedia('(max-width: 768px)')` 훅. iPad 세로까지 모바일, iPad 가로(1024+)는 PC 구성. CSS와 같은 768px 기준 공유 |
| 앱 셸 | App.tsx — Drawer `openedStateMode={isMobile ? 'overlap' : 'shrink'}` + shading + closeOnOutsideClick, 라우트 이동 시 네비 자동 닫힘 |
| CSS | styles.css 말미 "모바일(≤768px)" 레이어 — `100dvh`(iOS 주소창), 네비 76vw, 통계 그리드 2열, 카드 내부 가로 스크롤 격리, MissionControl 파이프라인 패널을 하단 가로 스트립으로, safe-area inset(노치·홈바) |
| PWA 메타 | index.html — viewport(`maximum-scale=1, viewport-fit=cover`), theme-color, `apple-mobile-web-app-*` 3종, apple-touch-icon. **manifest.json은 없음**(iOS 홈 화면 추가 수준) |

---

## 9. 실행·서비스·환경

### 상시 서비스 + 런처

- 작업 스케줄러 태스크 **"MAESTRO Background Service"** — 로그온 자동기동 + 5분 워치독. 설치/제거 `build/install_service.ps1 [-Uninstall]`. 액션은 `build/run_hidden.vbs`(완전 숨김, Defender 거부 대비 3회 재시도).
- `build/start_backend_service.ps1` — 멱등 워치독: 헬스 OK면 무동작 / 아니면 :8000 리스너 kill → `poetry run maestro-web`(127.0.0.1:8000) 재기동 → 90초 헬스 대기. 로그 `logs/backend_*.log`(14일 보관), `logs/watchdog.log`(500KB 캡).
- UI 진입: `launcher/launch.ps1` — 헬스 프로브 후 필요 시 백엔드 기동, Edge 앱 모드 창(전용 `launcher/profile`, 주 모니터 90%), Chrome 폴백. `run.ps1`(루트)은 위임 래퍼. 바로가기 생성은 `launcher/make_shortcuts.ps1`.
- frontend만 수정 시: `cd frontend; npm run build` 후 앱에서 Ctrl+R (백엔드 재기동 불필요).

### Tailscale 원격 접속 (2026-07-08 구성 — ⚠ 저장소 밖 호스트 수준 설정)

- `tailscale serve --bg 8000` → **https://thismine.tail4028fd.ts.net** → 127.0.0.1:8000 리버스 프록시 (PC 노드 `thismine`, 재부팅 후에도 유지).
- **tailnet 내부 전용**(본인 기기만 접근). **funnel(전체 공개) 절대 금지** — 서버측 인증이 로그인 게이트 수준이고 증권 API 자격증명을 보유하므로. 해제: `tailscale serve --https=443 off`.
- 저장소 안에는 Tailscale 설정 파일이 없음(의도됨). 백엔드도 127.0.0.1 바인딩 유지 — 0.0.0.0 노출 금지.

### 설정 (`config/master.env` — 값은 절대 기재 금지, 키 이름만)

- LLM: `LLM_PROVIDER`(claude_cli|internal), `INTERNAL_LLM_BASE_URL/API_KEY/CHAT_PATH/MODEL/MODEL_HIGH/MODEL_MID/MODEL_LOW/TIMEOUT_S/MAX_TOKENS/VERIFY_SSL`
- 경로/동시성: `WORKSPACE_DIR`, `DATA_DIR`, `MAX_CONCURRENT_AGENTS`, `MAX_CONCURRENT_MISSIONS`, `MAESTRO_URL`
- 텔레그램: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_NEWS_BOT_TOKEN`, `TELEGRAM_MEMORYBOOK_BOT_TOKEN`, `TELEGRAM_ALLOWED_USERS`, `TELEGRAM_NOTIFY_CHAT_ID`
- 증권: `TOSS_CLIENT_ID/SECRET/ACCOUNT_SEQ`, `KIS_APP_KEY/SECRET/ACCOUNT_NO/ACCOUNT_PROD/IS_VIRTUAL`
- 사용량/관측: `PLAN_NAME`, `PLAN_MULTIPLIER`, `DAILY_LIMIT_USD`, `OTEL_EXPORTER_OTLP_ENDPOINT`(선택)
- `core/config.py` 검색 순서: `MAESTRO_CONFIG` env → `<root>/config/master.env` → cwd 상대 → `<root>/.env`(legacy 경고) → `./.env`. 프로세스 env가 항상 우선.

---

## 10. 검증 (수정 후 반드시)

```powershell
poetry run python -m compileall -q -f src\maestro            # 문법
poetry run ruff check --select F401,F811,F841 src\maestro    # 미사용 코드
poetry run python build\verify_commander.py                  # Mock 미션 회귀 (이벤트 시퀀스·trace·캐시·fast-path)
poetry run python build\verify_phase5.py                     # 마이그레이션 시나리오 + trace 왕복
poetry run python build\verify_routes.py / verify_telegram.py / verify_v5.py / verify_v6.py
cd frontend; npm run build                                    # tsc + vite
```
전부 마지막 줄 "ALL PASS" / exit 0 이어야 함. (별도 `tests/` 디렉터리 없음 — 검증은 `build/verify_*.py`.)

---

## 11. 함정 모음 (재발 방지 — 전부 실제로 겪은 것)

1. **DevExtreme Drawer 직계 자식에 key 금지** — Drawer가 자식 DOM을 재배치해 React 리마운트 시 removeChild 크래시. 라우트 key는 안쪽 `.route-anim` 래퍼에만 (App.tsx 주석 참조).
2. **DevExtreme ScrollView를 Popup 안에서 쓰지 말 것** — 높이 계산 어긋나 하단 잘림. 일반 overflow div 사용.
3. **.ps1 파일은 UTF-8 BOM 필수** (한글 주석 시 PS 5.1 파싱 깨짐). 신규 .ps1은 ASCII 주석 권장. SQL도 동일 이슈로 v26+는 ASCII 주석.
4. **Task Scheduler ExecutionTimeLimit=0 필수** — 자식(백엔드)이 잡 오브젝트로 추적돼 제한 시 같이 죽음.
5. **claude CLI spawn이 WinError 5로 간헐 실패** — core/claude.py가 출력 시작 전 한정 3회 재시도(처리됨).
6. **storage._DDL에 새 컬럼 추가 금지** — §5 참조. runner는 duplicate-column 내성 있음.
7. **dx 다크 테마 기준** — 라이트 표면은 styles.css의 `[data-theme="light"] .dx-*` 오버라이드로 보정. 하드코딩 색 대신 var(--txt-muted) 등 변수 사용(--txt-dim은 다크에서 거의 안 보임).
8. **시간 입력 폭 ≥150px** (한국어 "오전 08:00" + 피커 아이콘). 이모지 버튼은 Windows에서 글리프 깨짐 — 텍스트 권장.
9. **frontend 절대좌표 컴포넌트(AgentVillage)** — 책상 등은 zone div 안이 아니라 컨테이너 직속에.
10. **텔레그램 봇 토큰 충돌**: 같은 토큰으로 폴링 2개 금지. 수동 재기동이 5분 워치독과 겹치면 패자 인스턴스가 Conflict 로그 — kill 후 즉시 단일 기동.
11. **venv는 프로젝트 내부 `.venv`** (poetry.toml `virtualenvs.in-project=true`) — 과거 캐시 경로 venv가 디스크 정리 도구에 지워져 전 에이전트 실행 불능(2026-06-11). 증상: API 200인데 모든 미션 $0.0 실패 + 'Control request timeout: initialize' → venv 무결성부터 확인.
12. **poetry run이 stdout을 삼키는 경우** — 진단 스크립트 출력은 파일로 우회.

---

## 12. 절대 불변 (CLAUDE.md 요약)

- HTTP 기존 엔드포인트(§6 ★ 8종 포함)·WS 13 이벤트·DB 기존 컬럼 의미 변경 금지 (추가만).
- MAX CLI 인증 유지, 상용 API 키 직접 사용 금지 (`LLM_PROVIDER=internal` 사내 전환만 허용).
- 단방향 의존: routes → mission_runner → commander/* → core/* → agents/registry.
- 모든 연결 정보는 `config/master.env` + `core/config.py` getter로만 — `os.getenv` 직접 호출 금지.
- `core/protocols.py`·`core/bus.py` TOPIC 상수·`parser_cache.py` 싱글톤·`mission_runner` semaphore 구조 보존.

---

## 13. 알려진 문서 불일치 (2026-07-09 조사 시 발견 — 코드가 정본)

1. **CLAUDE.md 파일 소유권 표의 `commander/run.py`·`commander/scheduler.py`·`commander/risk_gate.py`는 존재하지 않음.** 실제로는 실행 엔진이 `commander/commander.py`, 스케줄러는 `web/scheduler.py`, risk gate는 commander.py 내부 `_build_risk_repair_phases`.
2. **mission_router 모델 표기 불일치** — parser.py docstring(opus-4-8)과 commander.py 주석(haiku)이 다름. 실제 결정은 `core/claude.py`의 `MODEL_MAP["mission_router"]`.
3. **mission_runner 세마포어 기본값 표기 불일치** — docstring "기본 4" vs 주석 "기본 3". 런타임 값은 `config.max_concurrent_missions()`(master.env `MAX_CONCURRENT_MISSIONS`)가 결정.

---

## 14. 성능 최적화 (2026-07-09 구현)

### 백엔드

| 위치 | 변경 |
|---|---|
| web/main.py | GZipMiddleware(minimum_size=1024) — 첫 로드 전송량 약 -70%. 캐시 정책 3분기: `/assets/*` 1년 immutable · `/dx/*` 1일 · SPA 라우트 no-cache. 종료 시 공유 HTTP 클라이언트 일괄 aclose |
| core/storage.py | PRAGMA synchronous=NORMAL(WAL 조합) · get_today_stats를 epoch 범위 비교로 재작성(인덱스 사용) · success_rate_recent() 신설(SQL 집계 — 미션 원문 1000행 로드 제거) |
| migrations/v27_perf_indexes.sql | 인덱스 4종(§5) — 미션 상세 JOIN·trace·오늘 통계·프로젝트 메모리 조회 풀스캔 제거 |
| core/toss_client.py · kis_client.py | 요청마다 새 httpx.AsyncClient → 인스턴스 공유(+aclose). 토스 _get에 stale keep-alive 재시도 |
| core/toss_quotes.py | 모듈 공유 클라이언트(keepalive_expiry=30s — 6~8초 폴링에서 실제 재사용) |
| core/quotes.py | 라이브 TTL 시장별 분리(KR 6s/비국장 12s) · 콜드 스타트 국장은 토스 배치 우선 + 백그라운드 메타 보강(.info N+1 제거) · fetch_indices Semaphore(8)+실패 네거티브 캐시 |
| web/routes/portfolio.py | compute_balance가 _current_holdings 재사용 + single-flight 락(같은 tick의 /holdings·/balance 중복 계산 제거) · 검색/심리지수 세션 공유 |
| core/news.py · routes/news.py | RSS 세션 공유 · fetch-all 워치 병렬화(Semaphore 4, 텔레그램 flood 보호) · 피드 캐시 키에 limit 포함(정합성 버그 수정) |
| web/routes/stats.py | 성공률을 SQL 집계로 |

### 프론트엔드

| 위치 | 변경 |
|---|---|
| lib/usePolling.ts + 자체 폴러 9곳 | document.hidden 가드 + 복귀 시 경과 시간 체크 후 즉시 1회 — 백그라운드 탭 폴링 정지 |
| api/client.ts | getUsage 30s TTL+in-flight 병합(3곳 중복 폴링 통합) · getMarketIndices 20s TTL · **connectMissionWs 자동 재연결**(지수 백오프 최대 5회, 종결 이벤트 후 재연결 안 함) — 모바일 백그라운드 전환 시 미션 추적 유지 |
| contexts/notifications.tsx | 100건 폴링 → unread-count 경량 폴링 + 변화 시에만 전체 조회 |
| pages/Dashboard.tsx | listMissions 100→10 · deps boolean화 · hidden 가드 · 비용차트+미션그리드 lazy(RecentActivity) 분리 |
| components/PortfolioTab.tsx | 심리지수를 8초 틱에서 분리(10분) · 서브탭별 조건 폴링 · setState 내용 동일 시 참조 유지(8초마다 차트 6개 리렌더 제거) |
| components/MarkdownView.tsx | highlight.js 전체(190언어) → lib/common(~40) + React.memo — 채팅 청크 1,159→353KB |
| index.html + lib/dxTheme.ts | dx 테마 CSS 2벌(각 745KB) 다운로드 → 저장 테마 1벌만 주입, 반대 테마는 첫 전환 때 로드(FOUC 방지) |
| vite.config.ts | vendor-dx를 base/viz/grid 3분할 — 초기 로드는 base만, viz·grid는 해당 페이지 진입 시 · rehype-highlight 죽은 의존성 제거 |

### 계측 결과

- 프로덕션 번들: MissionControl 청크 1,159→353KB · 초기 JS 2,849KB→1,621KB(gzip 전송 약 455KB) · dx CSS 1,490→745KB(gzip 약 90KB).
- 검증: `verify_commander.py` ALL PASS · `verify_phase5.py` ALL PASS(v27 포함) · Tailscale 경유 gzip/immutable 헤더 실측 확인 · 데스크톱/모바일 프리뷰 스모크 통과.
