# 00 · MAESTRO 전체 아키텍처

> **MAESTRO** (Multi-Agent Execution, Synthesis & Task Routing Orchestrator, 구 AgentTower)
> 자연어 미션을 LLM 에이전트 28종으로 자동 분해·실행하는 개인용 데스크톱 웹앱.
> FastAPI 백엔드 + React/Vite 프런트 + SQLite 로컬. UI는 Edge 앱 모드 런처(`launcher/`)로 진입.

---

## 1. 계층 구조

```
프런트(React/Vite)  ── HTTP/WS ──►  FastAPI(web/)  ──►  commander/  ──►  agents/  ──►  core/(LLM·시세·뉴스)
   pages/* · components/*           routes/* · ws            분해·실행      28종 레지스트리     claude/quotes/news
                                       │
                                       ├── mission_runner (동시 미션 Semaphore=4, trace 주입)
                                       ├── scheduler (예약 미션·뉴스·스냅샷 30초 폴링)
                                       └── telegram/bot (소통 봇 + 뉴스 전용 봇)
                                            │
                                       core/storage (SQLite, aiosqlite) ◄── migrations/ (v2~v18)
```

**의존성 단방향**: `routes → mission_runner → commander/* → core/* → agents/registry`. 역방향 import 금지.

## 2. 핵심 설계 원칙 (CLAUDE.md 요약)

1. **외부 계약 불변** — HTTP 엔드포인트·WS 이벤트 13종·DB 기존 컬럼은 유지. 추가만 허용.
2. **에이전트 직접 호출 금지** — 협업은 `MessageBus`(`core/bus.py`) / `ContextBus`(`commander/context_bus.py`) 경유.
3. **외부 의존성 어댑터 격리** — LLM=`core/claude.py`, 시세=`core/quotes.py`/`kis_client.py`, 뉴스=`core/news.py`.
4. **claude-agent-sdk 인증** — MAX 계정 CLI subprocess (API 키 직접 사용 안 함).

## 3. 미션 실행 흐름 (가장 중요한 경로)

```
POST /api/missions (source: web|telegram|cli|schedule)
  → mission_runner.spawn_mission()  [Semaphore(4), trace_id 발급]
    → commander.run()
       1) parser.parse(mission)         mission_router 에이전트가 route JSON 분류 (LRU+TTL 캐시)
       2) TaskGraph 생성                phase 단위 의존성 그래프
       3) _run_phase() × N              asyncio.gather 병렬 실행
            └ _run_task() → agents/executor → core/claude (CLI subprocess)
            └ risk_manager 거부 시 adaptive replan
       4) save_report()                 워크스페이스 마크다운 저장 + haiku 요약
  → 진행 상황은 EventEmitter → MessageBus → ws_forwarder → WebSocket 스트림
```

**WS 이벤트 13종**: `parsing` · `graph` · `graph_updated` · `phase_start` · `agent_start` · `agent_progress` · `agent_done` · `risk_retry` · `replanned` · `mission_done` · `report_saved` · `error` · `cancelled`.

## 4. 에이전트 28종 (`agents/registry.py`)

라우터 1 + 오케스트레이터 4 + 워커 23.

| 도메인 | 오케스트레이터 | 주요 워커 |
|---|---|---|
| 라우팅 | — | `mission_router` (분류 전담) |
| 일반 | `general_orch` | general, researcher, writer, data_analyst, domain_expert, decision_planner |
| 코딩 | `dev_orch` | backend, frontend, database, devops, tester, code_reviewer, docs_writer |
| 주식 | `invest_orch` | market_data, strategy, backtester, **risk_manager(승인 게이트)**, equity_analyst, technical_analyst, reporter |
| 자산 | `wealth_orch` | portfolio_manager, budget_planner, tax_advisor |

- 모델 매핑은 `core/claude.py`의 `MODEL_MAP` — 현재 전 에이전트 `claude-opus-4-8`.
- 새 에이전트 추가 시 commander 코드 수정 불필요 (`registry.py` + `data/context_routes.json`만).

## 5. 백엔드 서브시스템

### web/routes/* (모두 `/api` prefix)
| 라우터 | prefix | 핵심 |
|---|---|---|
| missions.py | /api/missions | 미션 CRUD + WS 스트림 + `/{id}/trace` |
| schedules.py | /api/schedules | 예약 미션 CRUD + `/{id}/run` |
| news.py | /api/news | 뉴스 워치 CRUD + `/feed`(카테고리) |
| portfolio.py | /api/portfolio | 시세·심리·야간예상·deposit·스냅샷·`snapshot-config`(시각+주기) |
| quotes.py | /api/quotes | 관심종목 시세 + 워치 CRUD |
| agents.py | /api/agents | 목록·단발 실행·override·disabled |
| stats.py | /api/stats | 7일 통계·queue·active·health |
| usage.py | /api/usage | Claude 계정 한도 + 미션 비용 |
| assets.py | /api/assets | 자산 항목 CRUD + 순자산/개별 스냅샷 |
| admin.py | /api/admin | 잠금 비밀번호 verify/change |
| system.py | /api/system | open-path / file (로컬 연동, 루트 화이트리스트) |

### core/*
`protocols.py`(인터페이스) · `bus.py`(InProcessMessageBus + 토픽 상수) · `telemetry.py`(trace/span) · `models.py`(Task/TaskGraph/AgentResult/MissionResult) · `storage.py`(SQLite CRUD) · `claude.py`(MAX CLI 어댑터·MODEL_MAP) · `claude_usage.py`(OAuth 사용량) · `news.py`(Google News RSS·토픽) · `quotes.py`(yfinance·환율) · `kis_client.py`(KIS 보유종목) · `context.py`·`retry.py`.

### commander/*
`commander.py`(실행 엔진) · `parser.py`(+`parser_cache.py` LRU/TTL) · `emitter.py`(bus 단일 publish) · `dag.py`(서브태스크 확장) · `context_bus.py`(데이터 라우팅) · `save_report.py` · `router.py`(휴리스틱 fast-path).

### web/ 기타
`main.py`(FastAPI·lifespan: 마이그레이션→텔레그램→스케줄러) · `mission_runner.py`(동시성·trace) · `scheduler.py`(폴링) · `ws.py`·`ws_forwarder.py`(WS) · `schemas.py`(I/O).

## 6. 데이터 저장 (SQLite, `core/storage.py`)

주요 테이블: `missions` · `agent_results` · `scheduled_missions` · `news_watches` · `ticker_watches` · 포트폴리오(보유종목 스냅샷·야간예상·deposit) · 자산(`assets`·`networth_snapshots`·`asset_item_snapshots`) · `app_settings`(키-값) · `schema_migrations`.

**마이그레이션** `migrations/*.sql` — `runner.py`가 lifespan에서 statement 단위로 멱등 적용("duplicate column" 무시), `schema_migrations`로 1회성 보장.
- v2 trace_id/span_id · v3 started_at · v4 source · v5 scheduled_missions/working_dir · v6~v8 news_watches · v9 ticker_watches · v10~v18 포트폴리오·자산·net_worth·메타.

## 7. 자동 백그라운드 작업 (`web/scheduler.py`, 30초 폴링)

- **예약 미션**: `scheduled_missions` due → 자기 HTTP API(`POST /api/missions`, source=schedule) 호출.
- **뉴스 워치**: 지정 요일·시각에 키워드 TOP10 수집 → 텔레그램(뉴스 전용 봇) 발송.
- **자동 스냅샷**: `snapshot_time`(HH:MM) + `snapshot_every_days`(주기, 0=끔) 설정에 따라 **증권(기말·보유종목) + 자산(순자산·개별)** 스냅샷을 함께 기록. ADMIN에서 설정.

## 8. 실행 / 검증

- 백엔드 기동: `build/start_backend_service.ps1` (멱등). 8000 포트 점유 시 옛 python 프로세스 종료 후 재기동. 작업 스케줄러 워치독이 5분 내 자동 복구.
- 프런트 빌드: `cd frontend && npm run build` (tsc + vite).
- 회귀: `build/verify_commander.py`(Mock commander), `build/verify_routes.py`(라우트), `build/verify_phase5.py`(마이그레이션) 등.

## 9. 주의 / 함정 (실제 사례)

- 8000 포트 옛 프로세스에 새 코드 미반영 → 프로세스 종료 후 재기동.
- Windows 한국어 콘솔 cp949 → 진입점에서 UTF-8 reconfigure 적용됨.
- DevExtreme 차트는 테마 전환 시 `key={theme}` 필요, 폰트색은 리터럴 hex.
- **보안**: 서버는 `127.0.0.1` 바인딩 + 무인증 설계. 외부(모바일) 노출 전 인증 레이어 필수 — [99-known-issues.md](./99-known-issues.md) 참조.

_생성: 2026-06-15._
