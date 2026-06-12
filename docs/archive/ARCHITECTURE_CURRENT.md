# MAESTRO 현행 아키텍처 (2026-06-12 기준)

> 8개 분석 에이전트의 전수 코드 정독 + 교차 검증으로 작성된 **현행(as-is) 구조 문서**.
> 운영 가이드는 [SYSTEM_OVERVIEW.md](./SYSTEM_OVERVIEW.md), 작업 규칙은 [CLAUDE.md](./CLAUDE.md),
> 변경 이력은 [PHASE_HISTORY.md](./PHASE_HISTORY.md) 참고. 문서 간 충돌 시 코드가 정답.

---

## 1. 시스템 한 줄 요약

**maestro_web(Edge 앱 모드 런처) → 작업 스케줄러가 상시 구동하는 FastAPI(127.0.0.1:8000) →
규칙 라우터 + LLM 파서가 자연어 미션을 TaskGraph로 분해 → 22종 선언형 에이전트를
Claude Code CLI subprocess(MAX 계정)로 병렬 실행 → WebSocket 실시간 스트리밍 +
SQLite/마크다운 리포트 영속화.** 입력 4경로(웹·텔레그램·예약·CLI)가 동일 파이프라인으로 수렴.

## 2. 실행/배포 계층

| 구성요소 | 실체 |
|---|---|
| UI 진입점 | `..\maestro_web\launch.ps1` — 헬스체크 후 `msedge --app=http://127.0.0.1:8000` (Electron은 2026-06-12 제거, `electron_backup.zip` 보존) |
| 상시 구동 | Windows **작업 스케줄러 태스크** "MAESTRO Background Service" (실제 Windows 서비스 아님). 로그온 트리거 + 5분 워치독 → `build/run_hidden.vbs` → `start_backend_service.ps1`(멱등: `/api/stats` 살아있으면 즉시 종료) |
| 백엔드 프로세스 | `poetry run maestro-web --host 127.0.0.1 --port 8000`, 로그 `logs/backend.{log,err.log}` |
| 진입점 3종 | `maestro`(CLI REPL `tower>`) · `maestro-web`(FastAPI) · `maestro-telegram`(봇 독립 실행 — 평소엔 웹 lifespan 내 폴링) |
| 검증 | `tests/` 없음 — `build/verify_*.py` 6종이 회귀 검증 담당 |

## 3. 계층 구조 (단방향 의존: routes → mission_runner → commander → core → agents/registry)

```
[입력 4경로]                          [실행 코어]                         [LLM]
웹 UI (React/dist) ───┐
텔레그램 봇 ──────────┼─ HTTP/WS → web/routes → mission_runner
예약 스케줄러(30s폴링)┘              (semaphore, 기본 4)
CLI REPL ────────────── 직접 호출 ──→ Commander ──→ AgentExecutor ──→ ClaudeClient
                                     (commander/)    (agents/)        (core/claude.py)
                                          │                                │
                                     MessageBus ←─ 이벤트 13종       claude-agent-sdk
                                          │                          → Claude Code CLI
                                     ws_forwarder → WS → UI           subprocess (MAX 계정)
```

## 4. 에이전트 22종 (전부 `agents/registry.py`의 선언적 AgentConfig)

| domain | 오케스트레이터 | 실무 에이전트 |
|---|---|---|
| general (4) | general_orch | general, researcher, writer |
| dev (8) | dev_orch | frontend, backend, database, devops*, tester*, code_reviewer*, docs_writer* |
| invest (6) | invest_orch | market_data → strategy → backtester → risk_manager(승인 게이트) → reporter* |
| wealth (4) | wealth_orch | portfolio_manager, budget_planner, tax_advisor* |

(* = critical: false — 실패해도 미션 계속. `domain` 필드가 UI 분류의 단일 소스.)

- **모델 라우팅** (`core/claude.py` MODEL_MAP): commander·risk_manager=opus-4-7 /
  market_data·devops·docs_writer=haiku-4-5 / 나머지=sonnet-4-6.
  effort 5단계(balanced·thorough·max·xhigh·ultracode)로 티어 승격(xhigh/ultracode만 fable-5), max_turns ×1.0~3.0.
- **LLM 호출**: API 키 없음 — claude-agent-sdk → Claude Code CLI subprocess (MAX 20x 계정).
  중첩 세션 방지를 위해 CLAUDECODE 등 env 8종 제거한 클린 env.
- **도구**: Claude Code CLI **내장 도구**(Bash/Read/Write/WebSearch 등)가 실제 실행 수단.
  `AgentConfig.tool_names`는 UI 표시용 메타데이터일 뿐 실행을 제한하지 않음 — 통제는
  permission_mode(기본 bypassPermissions, exec_mode로 조절)뿐. (구 `tools/` 디스패치
  계층은 실행 경로 미연결 죽은 코드여서 제거 — `tools_backup.zip`)
- **risk_manager 게이트**: MDD ≤ -20% · Sharpe ≥ 0.5 · 승률 ≥ 40% · 수익 > 0% 중
  하나라도 미달 시 REJECTED → strategy→backtester→risk_manager 재실행 (미션당 1회).

## 5. 미션 실행 흐름

1. **접수** (`POST /api/missions`): uuid+trace_id 발급 → working_dir 탈출 차단 → DB draft →
   exec_mode 4종(auto/auto_edit/plan/ask)→permission_mode → 프로젝트 메모리(같은 working_dir
   최근 성공 3건) 주입 → semaphore(기본 4) 대기열.
2. **라우팅** (`commander/router.py`, LLM 없음): ≤60자 단순 질의=fast(파서 생략, Haiku 단일 task) /
   invest·wealth 복합=complex(Opus 파서) / 그 외=standard(Sonnet 파서).
   파서 결과 LRU 64·TTL 30분 캐시 (12s→30ms).
3. **DAG 실행**: 페이즈 내 asyncio.gather 병렬, 페이즈 간 순차. task별 재시도 3회(지수 백오프)
   + 에이전트별 circuit breaker. 오케스트레이터의 task_graph 반환 시 그래프 동적 확장.
   ※ `Task.depends_on`은 파싱만 되고 실행 로직 미사용 — 실제 의존성은 페이즈 순서 + context_keys.
4. **자동 복구** (각 미션당 1회): `data/context_routes.json` 기반 컨텍스트 자동 주입 ·
   risk REJECTED 재실행 파이프라인 · critical 실패 시 LLM 적응적 재계획.
5. **출력**: 13종 이벤트 → MessageBus → ws_forwarder → WS 스트리밍. 완료 시 Haiku 요약 +
   `workspace/missions/{타임스탬프}_{제목}.md` 리포트 + SQLite(`data/missions.db`, 마이그레이션
   v2~v9) + 선택적 OTLP export(`OTEL_EXPORTER_OTLP_ENDPOINT`).

## 6. 데이터·외부 연동

- **DB**: SQLite 단일 파일. missions / agent_results(trace 3컬럼+started_at) /
  scheduled_missions(v5) / news_watches(v6~v8) / ticker_watches(v9) / schema_migrations.
- **뉴스**: Google News RSS (API 키·LLM 불필요, 48h 컷) → 텔레그램 브리핑.
- **시세**: yfinance (한국 6자리 코드 .KS→.KQ 폴백, 10분 캐시) → 대시보드 위젯.
- **계정 사용량**: Claude CLI OAuth 토큰 재사용 → `api.anthropic.com/api/oauth/usage` (90초 캐시).
- **텔레그램**: 봇이 자기 서버의 HTTP/WS API만 호출(내부 모듈 직접 호출 금지),
  48시간 대화 맥락(`data/telegram_context.json`), 4096자 분할 전송.

## 7. 프런트엔드 (frontend/ — React 18 + TS + Vite 6 + DevExtreme)

- 7페이지: Dashboard(AgentVillage 2D 오피스) · MissionControl(탭 8개 터미널) · Schedules ·
  News · History(TraceTimeline gantt) · Agents(도메인 필터) · Usage(계정 한도).
- 상태는 Context 3개(Theme/ActiveMissions/MissionTabs)만, localStorage는 `lib/storage.ts` 경유만.
- 외부발 미션(텔레그램·예약)은 `GET /api/stats/active` 10초 폴링으로 동기화.
- WS 이벤트 13종 = 외부 계약 (`api/client.ts` WsEvent 유니언).

---

## 8. 2026-06-12 정비 내역 (이 문서와 함께 적용된 수정)

### 불필요 코드 제거
| 대상 | 내용 |
|---|---|
| `src/maestro/tools/` | 실행 경로 미연결 죽은 코드(외부 참조 0건) — `tools_backup.zip` 백업 후 삭제. 화이트리스트·경로 차단 등 안전장치는 애초에 동작하지 않았음(실제 도구는 CLI 내장) |
| `src/maestro/orchestrators/` | docstring 1줄짜리 빈 패키지(import 0건) — 같은 zip에 백업 후 삭제 |
| `AgentConfig.max_tokens` | executor가 전달하지 않는 미사용 필드 — base.py 정의·registry(risk_manager 16384) 제거 |
| `.env.example` KIS/UPBIT/LOG_LEVEL | 사용처 0건(AgentTower 잔재) 제거, 실사용 변수 전체로 재작성, MAESTRO_URL 8080→8000 |
| `frontend/vite.config.ts` `/ws` 프록시 | client.ts가 :8000 직결이라 미사용 — 제거 |

### 버그 수정
| 대상 | 내용 |
|---|---|
| 에이전트 도메인 분류 | `routes/agents.py`가 dev/invest 이진 분기 → general·wealth 7종이 전부 "invest"로 노출되어 Agents 페이지 "일반"·"자산관리" 탭이 항상 0건. **`AgentConfig.domain` 필드 신설(registry 단일 소스)** 후 라우트가 `cfg.domain` 사용. 분포: general 4 / dev 8 / invest 6 / wealth 4 |
| execMode 타입 | `TabSession.execMode`에 'auto'(Full Auto) 누락 → as-cast로 우회 중이었음. `ExecMode` 공유 타입 신설, 캐스트 2곳 제거 |

### 보안 개선
- `web/main.py` 기본 `--host` 0.0.0.0 → **127.0.0.1** (`/api/system/open-path` 등 로컬 연동
  라우트의 LAN 노출 방지. 서비스 스크립트는 원래 127.0.0.1 명시라 운영 동작 불변)

### 문서/주석 현행화
- CLAUDE.md: 에이전트 15종→22종, Electron 참조 제거, tools 어댑터 참조를 core/quotes·news로,
  파일 소유권 표의 electron/tests 행 교체
- SYSTEM_OVERVIEW.md: 마이그레이션 v2~v8→v2~v9, ticker_watches(v9) 표 추가, routes 인벤토리에 quotes/system 추가
- `agents/__init__.py` "10 specialized agents"→22종 / `migrations/runner.py` "호출되지 않음"(Phase 1 잔재)→현행화
- `web/schemas.py` 주석: effort 5종·exec_mode 4종·source에 schedule 반영
- `claude_usage.py` 60초→90초 캐시 / `telegram/bot.py` 대기 상한 주석 1시간→2시간
- 프런트 @자동완성 10종→실무 18종, /effort:xhigh·ultracode·/model:fable 자동완성 추가
  (파서는 이미 지원하던 명령)

### 검증 결과
- `build/verify_commander.py` · `verify_routes.py` · `verify_v5.py` · `verify_v6.py`(registry 22종 정합) ·
  `verify_phase5.py` · `verify_telegram.py` — **전부 ALL PASS**
- `frontend: tsc -b && vite build` — 통과 (dist 재생성)

### 알려진 잔여 이슈 (이번에 수정하지 않음)
- `Task.depends_on`이 실행 로직에서 미사용 — 외부 계약(파서 출력 스키마)이라 유지, 동작은 페이즈+context_keys
- WS 이벤트 스키마·HTTP 계약은 절대 변경 금지 영역이라 손대지 않음
- frontend 번들 2.78MB (DevExtreme) — vite 경고만, 로컬 서빙이라 영향 미미
