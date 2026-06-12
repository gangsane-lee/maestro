# SYSTEM_OVERVIEW.md — MAESTRO 단일 핸드오프 문서

> **다음 Claude Code 세션은 이 파일 하나로 시스템 전체를 파악한다.**
> 작성 기준: 2026-06-11 (Phase 0~5 완료 + 이후 기능 확장 전부 반영된 현재 상태 스냅샷)
> 함께 보는 문서: [`CLAUDE.md`](./CLAUDE.md)(작업 규칙) · [`PHASE_HISTORY.md`](./PHASE_HISTORY.md)(변경 이력·왜 이렇게 됐는가)
> ⚠️ `ARCHITECTURE.md`/`ARCHITECTURE_TO_BE.md`는 v1 시절 문서 — 역사 참고용, 현재 상태는 본 문서가 정본.

---

## 1. 시스템 한 줄 요약

**MAESTRO** (Multi-Agent Execution, Synthesis & Task Routing Orchestrator, 구 AgentTower)
— 자연어 미션을 28종 LLM 에이전트로 자동 분해·실행하는 개인용 데스크톱 앱.
입력 경로 3개(데스크톱 UI · 텔레그램 봇 · 예약 스케줄러), 부가 기능으로 뉴스 브리핑·계정 사용량 연동.

| 항목 | 값 |
|---|---|
| 위치 | `C:\Users\kanz9\Desktop\code\maestro` |
| 스택 | FastAPI(백엔드) + React 18/Vite/DevExtreme(프런트, Edge 앱 모드 창으로 표시) + SQLite |
| LLM | claude-agent-sdk, **MAX 계정 CLI 인증** (API 키 사용 금지) |
| 실행 | 바탕화면 **"MAESTRO Web"**(Edge 앱 모드, 리포 내 `launcher/`) 또는 `.\run.ps1`(동일 위임). **Electron은 2026-06-12 제거**(소스는 `../_archive/electron_backup.zip` 보존). 백엔드는 상시 서비스(아래 §8) |
| CLI | `poetry run maestro`(REPL) / `maestro-web`(서버) / `maestro-telegram`(봇 독립 실행) |
| 데이터 | dev: `./data/missions.db`, `./workspace/` · Electron 배포: `%APPDATA%\maestro\` |
| git | initial commit 1개뿐, **모든 작업이 미커밋 상태** — 커밋은 사용자 결정 대기 |

---

## 2. 아키텍처 — 하이브리드 2계층 위임

```
입력: [UI 탭] [텔레그램 봇] [예약 스케줄러]  →  POST /api/missions (source=web|telegram|schedule)
                                                      │
        routes/missions.py ── 프로젝트 메모리 주입(같은 working_dir 최근 성공 요약 3건)
                                                      │
        mission_runner ── Semaphore(4) · trace_id 발급 · 대기열 추적(running/waiting)
                                                      │
        Commander (총괄)
          ├─ fast path: router.classify가 ≤60자 정보질의 판정 → general 직접 (파서·요약 생략)
          └─ 그 외: parser가 mission_router(haiku) 에이전트 spawn → route JSON
                    ├─ standard → plan의 워커 1~2개 순차 페이즈로 직접 실행
                    └─ complex  → 오케스트레이터 1태스크 위임 → 대표가 TaskGraph 반환(JSON)
                                  → Commander가 sub-phase로 확장 (graph_updated 이벤트)
                    (캐시 LRU+TTL 30분, 키 extract_request(맥락 제거); 파싱 실패→general_orch 폴백)
                                                      │
        emitter → InProcessMessageBus(미션별 인스턴스) → ws_forwarder → WS 클라이언트
                                                      │
        완료: DB 저장(trace/span/parent/started_at) → report 저장 → (옵션) OTel export
```

- `commander/router.py`의 규칙 classify는 fast-path 판정만 담당. 그 외 분류·계획은 전부
  `mission_router` 에이전트(haiku, registry 정의)가 route JSON으로 수행 (parser가 spawn·파싱).
  주입된 프로젝트 메모리/탭 맥락은 `extract_request()`로 제거 후 처리 (마커 `=== 현재 요청 ===`).
- 요약: 결과 1개면 LLM 생략(본문 truncate), 멀티는 haiku — save_report.summarize_mission.
- risk_manager REJECTED 시 strategy→backtester→risk 재실행 1회, critical 실패 시 adaptive replan 1회.
- 에이전트 간 컨텍스트 자동 전달: `data/context_routes.json` (코드 수정 없이 라우팅 추가).

---

## 3. 에이전트 28종 (registry: `src/maestro/agents/registry.py`, MAESTRO_REDESIGN_v3)

라우팅: **mission_router**(haiku, 분류 전담)가 모든 비-fast 미션을 standard(워커 직접배정)/
complex(오케스트레이터 위임)로 판정. fast-path(≤60자 정보질의)는 router.classify가 general 직행.
기본 모델: mission_router·market_data·devops·docs_writer=haiku / risk_manager=opus / 나머지=sonnet.
effort 승격: max(+1, opus 상한) · xhigh(+1, fable 허용) · ultracode(+2, sonnet→fable, 턴 3배).

| 카테고리 | 대표(오케스트레이터) | 실무 에이전트 |
|---|---|---|
| (라우팅) | mission_router | — (분류만, route JSON 반환) |
| 일반 general | general_orch | general, researcher, writer, **data_analyst**(파일 EDA), **domain_expert**(전 분야 적응형 전문가), **decision_planner**(비교/결정/계획) |
| 코딩 dev | dev_orch | backend, frontend, database, devops, tester*, code_reviewer*, docs_writer* |
| 주식 invest | invest_orch | market_data, strategy, backtester, risk_manager(승인 게이트), **equity_analyst**(기업 펀더멘털), **technical_analyst**(차트), reporter* |
| 자산관리 wealth | wealth_orch | portfolio_manager, budget_planner, tax_advisor* (+market_data·reporter 차용) |

(* = critical: false — 실패해도 파이프라인 계속)
새 에이전트 추가 절차: registry 등록 → `core/claude.py` MODEL_MAP → `data/context_routes.json` →
frontend `components/AgentVillage.tsx`의 AGENT_META. commander 코드는 무수정.

---

## 4. 파일 인벤토리 (실측)

**백엔드 Python 54개** — `src/maestro/`
```
core/        protocols.py(계약) bus.py(MessageBus+TOPIC 13) telemetry.py(trace/span ctx)
             models.py(Task/TaskGraph/AgentResult/...) storage.py(SQLite 전체 CRUD)
             claude.py(SDK 래퍼·모델승격·spawn재시도·공통프리앰블) claude_usage.py(계정 한도 OAuth)
             news.py(Google News RSS) otel_export.py(OTLP JSON) context.py retry.py
commander/   commander.py(실행엔진) parser.py(미션→TaskGraph) parser_cache.py(싱글톤 LRU)
             router.py(4도메인 분류) dag.py(sub-phase 빌드) context_bus.py emitter.py save_report.py
agents/      registry.py(28종 정의) base.py executor.py
web/         main.py(lifespan: 마이그레이션→봇→스케줄러) mission_runner.py(semaphore·대기열)
             scheduler.py(예약미션+뉴스 30s 폴링) ws.py ws_forwarder.py schemas.py
web/routes/  missions.py agents.py stats.py usage.py schedules.py news.py quotes.py system.py _utils.py
telegram/    bot.py(폴링 봇·2일 맥락 ContextStore·send_notification)
migrations/  runner.py(idempotent·duplicate-column 내성) + v2~v9 SQL 8개
main.py      CLI REPL
```

**프런트 TS/TSX 19개** — `frontend/src/`
```
pages/       Dashboard(2D 오피스) MissionControl(탭·터미널) Schedules News History Agents Usage
components/  AgentVillage(캐릭터·모듈레벨 상태 영속) TraceTimeline AgentStatusBar UsageWidget SearchPalette
contexts/missions.tsx(탭 상태+mc_last_settings)  api/client.ts(전 API 타입)  lib/storage.ts(localStorage 헬퍼)
App.tsx(네비 7메뉴·테마·밝기·라우트 애니메이션)  styles.css(테마 변수·dx 라이트 오버라이드·모션)
```

**기타**: UI 진입은 리포 내 `launcher/`(Edge 앱 런처 — launch.ps1/vbs·make_shortcuts.ps1·resources/icon.ico, 런타임 `profile/`는 git 미추적). Electron은 2026-06-12 제거(소스만 `../_archive/electron_backup.zip`). 폴더 열기는 `POST /api/system/open-path`.
`build/` (검증 6: verify_commander/phase5/routes/telegram/v5/v6 · 서비스 3: install_service/start_backend_service/run_hidden.vbs · make_icon.py), `scripts/`(dev 진단: check_db/check_briefing), `run.ps1`(launcher 위임), `.env`(git 미추적).

---

## 5. DB (SQLite, 마이그레이션 v2~v9 — runner가 시작 시 자동 적용)

| 테이블 | 핵심 컬럼 | 용도 |
|---|---|---|
| missions | id, mission, success, total_cost, summary, **trace_id**(v2), **source**(v4: web/telegram/schedule/cli), **working_dir**(v5: 프로젝트 메모리 키) | 미션 기록 |
| agent_results | mission_id, task_id, agent, cost, duration_ms, **trace_id/span_id/parent_task_id**(v2), **started_at**(v3: 타임라인) | task 단위 결과 |
| scheduled_missions (v5) | schedule_type(daily/weekly/interval)+schedule_value(JSON), notify_telegram, next_run_at | 예약 미션 |
| news_watches (v6~v8) | keyword, time, **days**(v7: [0..6] 월=0, 빈=매일), **limit_count**(v8: 1~10), last_items(JSON) | 뉴스 브리핑 |
| ticker_watches (v9) | symbol(yfinance 형식, UNIQUE), label, created_at | 관심종목 시세 워치 (대시보드 위젯) |
| schema_migrations | version | idempotent 추적 |

규칙: 새 컬럼은 반드시 `migrations/vN_*.sql`로 (storage.py의 `_DDL`은 **v1 스키마 고정** — 건드리면 신규 DB에서 마이그레이션 충돌).

---

## 6. API + WS (외부 계약 — 기존 것 변경 금지, 추가만 허용)

```
POST/GET /api/missions · GET /api/missions/{id} · GET /api/missions/{id}/trace
DELETE /api/missions/{id}/cancel · WS /api/missions/{id}/ws
GET/POST /api/agents, /api/agents/{name}/run
GET /api/stats(+agent_stats 7일) · GET /api/stats/queue(대기열) · GET /api/stats/active(실행 중 에이전트)
GET /api/stats/health(uptime·봇·스케줄러·디스크/RAM) · GET /api/usage(+account 계정한도)
/api/quotes(관심종목 시세) + POST/DELETE /api/quotes/watches
/api/schedules CRUD + POST /{id}/run
/api/news/watches CRUD + POST /{id}/fetch + GET /api/news/preview?q=
```
WS 이벤트 13종(불변): parsing graph graph_updated phase_start agent_start agent_progress
agent_done risk_retry replanned mission_done report_saved error cancelled
(`core/bus.py` TOPIC_* 상수와 1:1. mission_done 후 report_saved가 오므로 WS는 5초 tail-drain)

---

## 7. 부가 기능 동작 위치

| 기능 | 구현 위치 |
|---|---|
| 텔레그램 미션 (2일 맥락, source=telegram) | `telegram/bot.py` — maestro-web lifespan에서 폴링. `/reset` 맥락 초기화, TELEGRAM_ALLOWED_USERS 화이트리스트 |
| 뉴스 브리핑 (요일·시각·TOP N, LINK 하이퍼링크 HTML) | `core/news.py` + `web/scheduler.py` run_news_watch — **전용 봇** TELEGRAM_NEWS_BOT_TOKEN으로 발송 |
| 예약 미션 (완료 시 텔레그램 요약) | `web/scheduler.py` 30초 폴링, 자기 자신 HTTP 호출(source=schedule) |
| 프로젝트 메모리 | routes/missions.py — 같은 working_dir 성공 요약 3건 주입(탭 맥락 있으면 생략) |
| 계정 사용량 한도(claude.ai와 동일 수치) | `core/claude_usage.py` — `~/.claude/.credentials.json` OAuth로 `api.anthropic.com/api/oauth/usage`, 60s 캐시 |
| 실행 모드 4종 | auto(완전자동·bypassPermissions) / auto_edit / plan / ask — Shift+Tab 순환, mc_last_settings로 기억 |
| 대시보드 2D 오피스 | AgentVillage — 위치 상태 **모듈 레벨 영속**(탭 전환 유지), 첫 동기화는 텔레포트, 책상 점등 |
| 완료 알림 | MissionControl notifyDesktop(아이콘·클릭 포커스) + playChime(WebAudio) |
| OTel export (선택) | OTEL_EXPORTER_OTLP_ENDPOINT 설정 시에만 — Phase 6 후보의 유일한 잔여는 없음(구현됨) |

---

## 8. 실행·서비스·환경

- **상시 서비스**: 작업 스케줄러 태스크 "MAESTRO Background Service" — 로그온 자동기동 + 5분 워치독.
  설치/제거 `build/install_service.ps1 [-Uninstall]`. 런처는 멱등(포트 8000 살아있으면 무동작).
- 수동 재기동: 포트 8000 프로세스 종료 → `build/start_backend_service.ps1` (또는 워치독이 5분 내 복구).
  frontend만 수정 시 `npm run build` 후 앱에서 Ctrl+R이면 충분(백엔드 재기동 불필요).
- `.env` 키: WORKSPACE_DIR, DATA_DIR, TELEGRAM_BOT_TOKEN(소통 @thismine_claude_bot),
  TELEGRAM_NEWS_BOT_TOKEN(뉴스 @thismine_newsroom_bot), TELEGRAM_ALLOWED_USERS,
  TELEGRAM_NOTIFY_CHAT_ID(선택), MAESTRO_URL, MAX_CONCURRENT_MISSIONS(선택), OTEL_...(선택)
- 로그: `logs/backend.log`, `logs/backend.err.log`

---

## 9. 검증 (수정 후 반드시)

```powershell
poetry run python -m compileall -q -f src\maestro            # 문법
poetry run ruff check --select F401,F811,F841 src\maestro    # 미사용 코드
poetry run python build\verify_commander.py                  # Mock 미션 회귀 (이벤트·trace·캐시)
poetry run python build\verify_v5.py / verify_v6.py / verify_telegram.py / verify_phase5.py
cd frontend; npm run build                                    # tsc + vite
```
전부 마지막 줄 "ALL PASS" / exit 0 이어야 함.

---

## 10. 함정 모음 (재발 방지 — 전부 실제로 겪은 것)

1. **DevExtreme Drawer 직계 자식에 key 금지** — Drawer가 자식 DOM을 재배치해 React 리마운트 시
   removeChild 크래시. 라우트 key는 안쪽 `.route-anim` 래퍼에만 (App.tsx 주석 참조).
2. **DevExtreme ScrollView를 Popup 안에서 쓰지 말 것** — 높이 계산 어긋나 하단 잘림. 일반 overflow div 사용.
3. **.ps1 파일은 UTF-8 BOM 필수** (한글 주석 시 PS 5.1 파싱 깨짐). 신규 .ps1은 ASCII 주석 권장.
4. **Task Scheduler ExecutionTimeLimit=0 필수** — 자식(백엔드)이 잡 오브젝트로 추적돼 제한 시 같이 죽음.
5. **claude CLI spawn이 WinError 5로 간헐 실패** — core/claude.py가 출력 시작 전 한정 3회 재시도(이미 처리됨).
6. **storage._DDL에 새 컬럼 추가 금지** — §5 참조. runner는 duplicate-column 내성 있음.
7. **dx 다크 테마 상시 로드** — 라이트 모드 표면은 styles.css의 `[data-theme="light"] .dx-*` 오버라이드로 보정.
   하드코딩 색 대신 var(--txt-muted) 등 변수 사용 (--txt-dim은 다크에서 거의 안 보임 — 메타 텍스트에 쓰지 말 것).
8. **시간 입력 폭 ≥150px** (한국어 "오전 08:00" + 피커 아이콘). 이모지 버튼은 Windows에서 글리프 깨짐 — 텍스트 권장.
9. **frontend 좌표 컴포넌트(AgentVillage)** — 책상 등 절대좌표 요소는 zone div 안이 아니라 컨테이너 직속에.
10. 텔레그램 봇 토큰 충돌: 같은 토큰으로 폴링 2개 금지 (구 claude-code-telegram 폴더는 미사용 상태 유지).
    수동 재기동이 5분 워치독과 겹치면 패자 인스턴스가 Conflict 로그를 남김 — kill 후 즉시 단일 기동.
11. **venv는 프로젝트 내부 `.venv`** (poetry.toml `virtualenvs.in-project=true`) — 과거 `pypoetry\Cacheirtualenvs`에 있다가
    디스크 정리 도구가 "Cache" 경로를 청소하며 site-packages가 소실, 전 에이전트 실행 불능 장애 발생(2026-06-11).
    증상 식별법: API는 200인데 모든 미션이 $0.0 실패 + 'Control request timeout: initialize' 로그 → venv 무결성부터 확인.

---

## 11. 절대 불변 (CLAUDE.md 요약)

- HTTP 기존 엔드포인트·WS 13 이벤트·DB 기존 컬럼 의미 변경 금지 (추가만).
- MAX CLI 인증 유지, API 키 직접 사용 금지.
- 단방향 의존: routes → mission_runner → commander/* → core/* → agents/registry.
- `core/protocols.py`·`core/bus.py` TOPIC 상수·`parser_cache.py` 싱글톤 패턴·`mission_runner` semaphore 구조 보존.
