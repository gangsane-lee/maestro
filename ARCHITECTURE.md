# MAESTRO — 시스템 아키텍처

> MAESTRO는 **LLM 멀티 에이전트 오케스트레이션**을 데스크톱 앱으로 감싼 개인 작업실입니다.
> 자연어 미션 한 줄을 **TaskGraph(다단계 에이전트 실행 그래프)** 로 분해해 병렬·직렬로 실행하고,
> 진행 상황을 WebSocket으로 실시간 스트리밍합니다.
> 도메인은 **DEV(코드 작업)** 과 **INVEST(시장 분석·백테스트)** 두 갈래로 나뉘며, 모든 데이터는 로컬 SQLite에 저장됩니다.

---

## 0. 한눈 요약

| 항목 | 내용 |
|---|---|
| 형태 | Electron 데스크톱 앱 (Windows x64 NSIS 인스톨러) |
| 백엔드 | FastAPI + Uvicorn (127.0.0.1:8000) |
| 프론트엔드 | React 18 + Vite 6 + TypeScript + DevExtreme + react-three-fiber |
| 에이전트 런타임 | `claude-agent-sdk` (MAX 계정 CLI 인증) |
| 데이터 | SQLite (`aiosqlite`) + 마크다운 리포트 |
| 패키지 | Poetry 단일 워크스페이스 (Python ≥ 3.12) |
| 진입점 | `maestro-web` (HTTP/WS), `maestro` (CLI), `maestro-telegram` (Telegram bot) |
| 에이전트 수 | 15종 (DEV 8 · INVEST 5 · 오케스트레이터 2) |

---

## 1. 빠른 시작

```powershell
# 1) 의존성 설치 (한 번만)
cd C:\Users\kanz9\projects\maestro
poetry install
cd frontend && npm install && cd ..
cd electron && npm install && cd ..

# 2) frontend 빌드 (변경 후 매번)
cd frontend && npm run build && cd ..

# 3) 실행
cd electron
npm start                          # 또는 바탕화면 THISMINE\MAESTRO.lnk
```

Electron이 백엔드(`maestro-web`)를 자동 spawn → 8000 listen 대기 → `BrowserWindow`로 `http://127.0.0.1:8000` 로드 → 사용자가 미션 입력창에서 작업.

데이터 위치 (Windows):
- 워크스페이스: `%APPDATA%\maestro\workspace\` (에이전트가 만든 파일·리포트)
- DB: `%APPDATA%\maestro\data\missions.db`

---

## 2. 아키텍처 전경

```
┌──────────────────────────────────────────────────────────────────────────┐
│                          Electron 메인 프로세스                            │
│                       (electron/main.js, preload.js)                       │
│                                                                          │
│   ┌──────────────┐    spawn     ┌────────────────────────────────────┐  │
│   │  BrowserWin  │ ◄──────────► │   maestro-web (Uvicorn:8000)   │  │
│   │   (Chrome)   │   HTTP/WS    │      FastAPI + claude-agent-sdk    │  │
│   └──────┬───────┘              └────────┬────────────────┬──────────┘  │
│          │                                │                │              │
│  loadURL │                                │ aiosqlite      │ subprocess   │
│  127.0.0.1:8000                           ▼                ▼              │
│                                  ┌─────────────┐   ┌──────────────────┐  │
│                                  │ missions.db │   │  claude CLI      │  │
│                                  │  (SQLite)   │   │  (MAX 계정 인증) │  │
│                                  └─────────────┘   └────────┬─────────┘  │
└────────────────────────────────────────────────────────────┼─────────────┘
                                                             │
                                                             ▼
                                                   Anthropic API
                                                   (Opus/Sonnet/Haiku)
```

**한 번의 미션 실행 한 줄**:
브라우저 입력 → POST `/api/missions` → FastAPI가 백그라운드 `_run_mission_bg`를 띄움 → `commander.run()`이 LLM으로 mission을 TaskGraph로 분해 → 각 phase를 `asyncio.gather`로 병렬 실행 → 매 단계 이벤트를 WS로 client에 push → mission_done이면 마크다운 리포트를 `workspace/missions/`에 저장.

---

## 3. 디렉토리 트리

```
maestro/
├── ARCHITECTURE.md            ← 본 문서
├── pyproject.toml             ← Poetry, Python ≥3.12, scripts 3개
├── src/maestro/
│   ├── main.py                ← maestro CLI 진입점
│   ├── agents/
│   │   ├── registry.py        ← 15종 에이전트 정의 (AGENT_REGISTRY)
│   │   ├── base.py            ← 에이전트 베이스 모델
│   │   ├── executor.py        ← 단일 에이전트 실행 래퍼
│   │   ├── dev/               ← DEV 도메인 system_prompt 모음
│   │   └── invest/            ← INVEST 도메인 system_prompt 모음
│   ├── commander/
│   │   ├── commander.py       ← Commander.run() — TaskGraph 오케스트레이션
│   │   ├── parser.py          ← MissionParser — 자연어 → TaskGraph (LLM)
│   │   └── router.py          ← classify() — fast-path 분류
│   ├── core/
│   │   ├── claude.py          ← ClaudeClient (claude-agent-sdk 래퍼)
│   │   ├── models.py          ← Task, TaskGraph, AgentResult, MissionResult
│   │   ├── context.py         ← MissionContext (에이전트 간 결과 공유)
│   │   ├── retry.py           ← circuit_registry + RetryConfig
│   │   └── storage.py         ← MissionStorage (aiosqlite)
│   ├── tools/
│   │   ├── bash_tool.py
│   │   ├── file_tools.py
│   │   └── market_tools.py    ← pykrx/yfinance/pyupbit 래퍼
│   ├── web/
│   │   ├── main.py            ← maestro-web 진입점 (uvicorn)
│   │   ├── schemas.py         ← Pydantic 스키마
│   │   ├── ws.py              ← WebSocketManager, _queues, _tasks, cleanup
│   │   └── routes/
│   │       ├── missions.py    ← POST /missions, WS /missions/{id}/ws
│   │       ├── agents.py      ← GET /agents, POST /agents/{name}/run
│   │       ├── stats.py       ← GET /stats (7일 집계)
│   │       └── usage.py       ← GET /usage (오늘 비용/한도)
│   └── telegram/bot.py        ← maestro-telegram
├── frontend/
│   ├── package.json           ← Vite 6, React 18
│   ├── vite.config.ts         ← /api → :8000 proxy, /ws → ws://:8000
│   └── src/
│       ├── App.tsx            ← 라우팅 + Context 3개 + SearchPalette 마운트
│       ├── main.tsx           ← ReactDOM 부트스트랩 + DevExtreme 라이선스
│       ├── styles.css         ← 28개 CSS variable + 컴포넌트 클래스
│       ├── styles/tokens.css  ← 디자인 토큰 (--space-* --radius-* --ease-*…)
│       ├── api/client.ts      ← 엔드포인트 8개 + connectMissionWs()
│       ├── lib/storage.ts     ← localStorage 키 중앙화 + 템플릿 모델
│       ├── contexts/missions.tsx  ← MissionTabsProvider, TabSession
│       ├── components/
│       │   ├── AgentStatusBar.tsx
│       │   ├── UsageWidget.tsx
│       │   └── SearchPalette.tsx  ← Ctrl+/ 미션 검색 모달
│       ├── features/mission/
│       │   └── useMissionDropdown.ts  ← @ / 자동완성 hook
│       └── pages/
│           ├── Dashboard.tsx       ← 통계 + 3D 씬 + 활성 미션 카드
│           ├── MissionControl.tsx  ← 미션 입력·로그·파이프라인
│           ├── History.tsx         ← lazy
│           ├── Agents.tsx          ← lazy
│           └── Usage.tsx           ← lazy
├── electron/
│   ├── main.js                ← Electron 메인 (백엔드 spawn + window)
│   ├── preload.js             ← contextBridge 노출 API
│   ├── package.json           ← electron-builder (NSIS)
│   └── resources/icon.ico     ← 멀티 해상도 ico (16/24/32/48/64/128/256)
└── workspace/  data/          ← 런타임 생성 (.gitignore)
```

---

## 4. 컴포넌트별 책임

### 4.1 Electron Wrapper — `electron/main.js`

- **진입**: `app.whenReady()` → `startPythonBackend()` ([main.js:93](electron/main.js#L93)) → `waitForBackend()` → `createWindow()`
- **preCheck**: 8000이 이미 listen 중이면 백엔드 spawn 생략 — 외부에서 띄운 백엔드 재사용 ([main.js:96-107](electron/main.js#L96))
- **spawn 환경변수**: `PATH(+npm bin)`, `WORKSPACE_DIR`, `DATA_DIR`, `PYTHONUNBUFFERED=1`, `PYTHONUTF8=1`, `PYTHONIOENCODING=utf-8` ([main.js:40-48](electron/main.js#L40))
- **로드 URL**: 무조건 `http://127.0.0.1:8000` (dev/prod 동일) — 캐시 clear 후 `loadURL`
- **single instance / 클립보드 IPC**: `setAppUserModelId('com.maestro.desktop')`, `ipcMain.handle('clipboard-write')`
- **종료 시**: `taskkill /pid <pid> /f /t` (Windows) — 백엔드 자식 프로세스까지 정리
- **DevTools 자동 호출 제거**: 사용자가 Ctrl+Shift+I로 수동 호출
- **빌드**: `npm run build` → `electron-builder --win --x64` → `dist-electron/` NSIS 인스톨러

### 4.2 FastAPI 백엔드 — `src/maestro/web/`

- **진입**: [`maestro.web.main:app`](src/maestro/web/main.py)
- **시작 시점**: `import` 직후 `sys.stdout/stderr.reconfigure(encoding="utf-8", errors="replace")` — Windows cp949 → UTF-8 강제 ([main.py:10-17](src/maestro/web/main.py#L10))
- **lifespan**: `MissionStorage.initialize()` + 4개 라우터에 의존성 주입
- **CORS**: localhost:3000 (Vite dev) + 127.0.0.1:8000 (Electron)
- **정적 서빙**: `frontend/dist`가 있으면 루트에 `StaticFiles(html=True)` 마운트 ([main.py:75-77](src/maestro/web/main.py#L75))
- **라우터**: 4개 (missions / agents / stats / usage)

### 4.3 Commander · Parser · Router — `src/maestro/commander/`

**Commander.run(mission, on_event, run_options)** ([commander.py](src/maestro/commander/commander.py))의 흐름:

1. **`_emit("parsing")`** — 클라이언트에 "분석 시작" 알림
2. **`router.classify(mission)`** — 정규식·키워드 기반 fast-path 판별 (간단한 요청은 LLM 파서 생략)
3. **fast-path** → 단일 `general` Task를 즉시 생성 / **standard** → `parser.parse(mission, model=...)` (LLM 호출, Sonnet 기본)
4. **`_emit("graph", phases, total_tasks, tasks[])`** — UI에 전체 파이프라인 카드 표시
5. **phase loop** — `phase_start` → `asyncio.gather(*[run_task(t) for t in phase_tasks])`
6. **각 Task 실행**: `circuit_registry.call(agent, ...)` — `RetryConfig(max_attempts=3, backoff)`로 transient 실패 자동 재시도
7. **자동 컨텍스트 주입**: `_AUTO_CONTEXT_MAP` 정의에 따라 이전 phase 결과를 다음 phase 프롬프트에 prepend (backend → frontend/tester/code_reviewer)
8. **risk_manager REJECTED** → invest 파이프라인(strategy → backtester → risk_manager) 한 번 재실행, `_emit("risk_retry")` 발송
9. **critical 실패** → Opus가 남은 phases를 재계획, `_emit("replanned")` 발송 (1회 한정)
10. **mission 종료** → `_save_report()`로 `workspace/missions/{YYYYMMDD_HHMM}_{slug}.md` 저장 → `_emit("mission_done")`

**Parser** ([parser.py](src/maestro/commander/parser.py)): LLM이 system prompt 안에 정의된 JSON 스키마(`{phases: [[{id, agent, description, depends_on, context_keys, critical}, ...], ...]}`)로 응답하도록 강제. 응답이 valid JSON이지만 스키마가 어긋나면 `_fallback_graph(mission)`로 안전 우회 (parser.py:202-241).

### 4.4 Agent Registry — `src/maestro/agents/registry.py`

15개 에이전트가 dict로 등록되어 있음. 각 항목:

```python
"frontend": Agent(
    name="frontend",
    description="React/Vite 컴포넌트·라우팅·상태 관리",
    model="claude-sonnet-4-6",
    tool_names=["Read","Edit","Write","Glob","Grep","Bash"],
    max_turns=20,
    critical=True,
    domain="dev",
    is_orchestrator=False,
    system_prompt=DEV_FRONTEND_PROMPT,
)
```

도메인·모델·역할 표는 §7 참고.

### 4.5 ClaudeClient — `src/maestro/core/claude.py`

- `claude-agent-sdk`(공식) 래퍼 — Anthropic API 직접 호출이 아니라 **로컬에 설치된 `claude` CLI를 subprocess로 spawn**해 MAX 계정 정액 인증을 활용 (API 키 불필요)
- **핵심 메서드**: `run_agent(agent_name, system_prompt, prompt, cwd, max_turns, run_options) -> (text, AgentRunMetrics)`
- **RunOptions 필드**:
  - `model_override` — 에이전트 기본 모델 덮어쓰기
  - `effort` — `"balanced"` (1.0×) / `"thorough"` (1.5×) / `"max"` (2.0×) — max_turns 곱셈
  - `permission_mode` — `"bypassPermissions"` / `"acceptEdits"` / `"plan"`
- **`ThinkingConfigAdaptive(type="auto")`** — 모든 에이전트에 extended thinking 자동 적용

### 4.6 MissionStorage — `src/maestro/core/storage.py`

DB 스키마는 §10 참고. 핵심 메서드:
- `insert_mission_draft(mission, started_at, model, effort) -> db_id` — POST 직후 즉시 draft 행 삽입 (취소·실패도 흔적 남도록)
- `complete_mission(db_id, ended_at, success, total_cost, summary, results[])` — draft를 결과로 UPDATE + `agent_results` 일괄 삽입
- `save_mission(...)` — draft 없이 단일 INSERT (CLI 경로)
- `get_today_stats()`, `total_cost()`, `recent_missions_since(cutoff_ts)` — stats/usage 라우터용

### 4.7 Frontend — `frontend/src/`

- **5 페이지** (`pages/`): Dashboard, MissionControl, History, Agents, Usage — Dashboard/MissionControl만 eager, 나머지 셋은 `React.lazy()`로 코드 스플리팅 ([App.tsx](frontend/src/App.tsx))
- **3 Context**: `ThemeContext` (다크/라이트 + 밝기), `ActiveMissionsContext` (어느 에이전트가 어느 탭에서 실행 중인지), `MissionTabsContext` (탭별 상태 — 최대 8개)
- **API 클라이언트** ([client.ts](frontend/src/api/client.ts)) — `request<T>` 헬퍼 + `connectMissionWs(missionId, onEvent, onClose)` (자동 진단 로그 포함)
- **lib/storage** — `STORAGE_KEYS` 상수 + typed `getJSON/setJSON/getString/setString` + `loadTemplates/saveTemplates`
- **디자인 토큰** — `styles/tokens.css`에 공간/모서리/easing/elevation/glow 분리

---

## 5. 미션 실행 흐름 (Sequence)

```
User                Frontend            FastAPI(missions.py)    Commander           Anthropic
 │                     │                       │                     │                  │
 │ "Enter" or 클릭     │                       │                     │                  │
 ├────────────────────►│                       │                     │                  │
 │                     │ POST /api/missions    │                     │                  │
 │                     ├──────────────────────►│                     │                  │
 │                     │                       │ insert_draft        │                  │
 │                     │                       │ create_queue        │                  │
 │                     │                       │ create_task ────────►                  │
 │                     │ {mission_id, db_id}   │                     │                  │
 │                     │◄──────────────────────┤                     │                  │
 │                     │                       │                     │ emit("parsing")  │
 │                     │ WS /ws connect        │                     │                  │
 │                     ├──────────────────────►│                     │                  │
 │                     │ ◄─── parsing ─────────│                     │ classify → parser│
 │                     │ ◄─── graph ───────────│                     │                  │
 │                     │                       │                     │ phase loop ─────►│
 │                     │ ◄─── phase_start ─────│                     │ asyncio.gather   │
 │                     │ ◄─── agent_start ─────│                     │  ┌─ run_agent ──►│
 │                     │ ◄─── agent_progress ──│                     │  │ (delta…)     │
 │                     │ ◄─── agent_done ──────│                     │  └─ result      │
 │                     │ ◄─── … (반복) ────────│                     │                  │
 │                     │ ◄─── mission_done ────│                     │ save_report      │
 │                     │                       │ complete_mission    │                  │
 │                     │                       │ cleanup(5min later) │                  │
```

**중요 디테일**:
- 큐는 `_queues[mission_id]` (`asyncio.Queue`)에 백엔드가 putting → WS 연결 후 `_send_loop`가 빼서 `ws.send_json()` ([ws.py](src/maestro/web/ws.py))
- WS 연결 전 putting된 이벤트도 큐에 쌓여있어 누락 없음
- 매 `ws.send_json()`은 try/except로 감싸 직렬화 실패 시 `ws_send_failed` 로그만 남기고 다음 이벤트로 진행 ([missions.py:248-264](src/maestro/web/routes/missions.py#L248))
- 미션 종료 5분 후 `_queues`/`_tasks` 자동 정리 — 늦은 재연결 허용

---

## 6. WebSocket 이벤트 사전

| 타입 | 페이로드 핵심 필드 | 클라이언트 동작 |
|---|---|---|
| `parsing` | `mission` | "⟳ Analyzing mission..." 로그 |
| `graph` | `phases`, `total_tasks`, `tasks[]` | 파이프라인 카드 렌더 + 진행률 0% |
| `graph_updated` | `agent`, `added_tasks[]` | 동적으로 새 에이전트 카드 추가 |
| `phase_start` | `phase`, `tasks[]` | `── Phase N ──` 헤더 로그 |
| `agent_start` | `task_id`, `agent` | 카드 상태 `running`, AgentStatusBar 점등 |
| `agent_progress` | `progress_type` (text_delta·thinking·tool_use·tool_result·task_progress) | 에이전트 카드 우측 stream preview, 또는 dim 로그 줄 |
| `agent_done` | `success`, `cost`, `duration_ms`, `content_preview` | ✓/✗ + 비용 + 1줄 미리보기 |
| `risk_retry` | `attempt`, `reason` | "Risk Retry" 노란 단락 |
| `replanned` | `phase`, `new_phases` | "Adaptive Replan" 헤더 |
| `mission_done` | `success`, `total_cost`, `summary` | 결과 배너, running=false |
| `report_saved` | `path` | "Saved: ..." 클릭 시 클립보드 복사 |
| `error` | `message` | 빨간 ✗ 로그, running=false |
| `cancelled` | — | "Cancelled." 회색 로그 |
| `ping` | — | (25초 idle 시 keepalive, 클라이언트 무시) |

타입 정의: [`WsEvent`](frontend/src/api/client.ts#L55) 유니언.

---

## 7. 에이전트 도메인 표 (15종)

| 도메인 | 이름 | 모델(기본) | max_turns | critical | 역할 |
|---|---|---|---|---|---|
| Orchestrator | `dev_orch` | Sonnet | 8 | ✓ | 복잡한 DEV 미션을 phases로 설계 |
| Orchestrator | `invest_orch` | Sonnet | 6 | ✓ | INVEST 미션을 strategy→backtest→risk 순서로 설계 |
| DEV | `general` | Sonnet | 15 | ✓ | 범용 fall-back (분류 실패 또는 fast-path) |
| DEV | `frontend` | Sonnet | 20 | ✓ | React/Vite/TS 컴포넌트·라우팅 |
| DEV | `backend` | Sonnet | 20 | ✓ | FastAPI/Python/DB 작업 |
| DEV | `database` | Sonnet | 15 | ✓ | 스키마·마이그레이션·쿼리 튜닝 |
| DEV | `devops` | Haiku | 10 | — | 빌드·배포·CI·Docker |
| DEV | `tester` | Sonnet | 15 | ✓ | pytest·jest·E2E |
| DEV | `code_reviewer` | Sonnet | 10 | — | 정적 리뷰·리팩토링 제안 |
| DEV | `docs_writer` | Haiku | 8 | — | 문서·docstring |
| INVEST | `market_data` | Haiku | 8 | ✓ | pykrx/yfinance/pyupbit 데이터 수집 |
| INVEST | `strategy` | Sonnet | 15 | ✓ | vectorbt 전략 코드 작성 |
| INVEST | `backtester` | Sonnet | 12 | ✓ | 백테스트 실행·지표 계산 |
| INVEST | `risk_manager` | **Opus** | 8 | ✓ | 백테스트 결과 승인/거부 (REJECTED 시 재시도) |
| INVEST | `reporter` | Sonnet | 10 | — | 마크다운 리포트 생성 |

system_prompt 위치: `src/maestro/agents/dev/__init__.py` 와 `src/maestro/agents/invest/__init__.py` (도메인별 상수로 모아둠).

---

## 8. 모델 · effort · permission 매트릭스

### 모델 선택 로직
- 에이전트별 기본은 `registry.py`의 `model` 필드
- `RunOptions.model_override`로 사용자가 강제 가능 (UI 헤더 드롭다운)
- Parser는 `router.classify()`가 추천한 모델 또는 override 우선

### effort × max_turns
| effort | 배수 | 의미 |
|---|---|---|
| `balanced` | 1.0× | 일반 작업 |
| `thorough` | 1.5× | 더 많은 도구 호출 허용 |
| `max` | 2.0× | 디버깅·복잡 미션 (비용 큼) |

### permission_mode
| 값 | 동작 | UI 매핑 |
|---|---|---|
| `bypassPermissions` | 모든 파일 쓰기·bash 자동 승인 | 헤더의 "최상위 권한" 빨간 토글 ON |
| `acceptEdits` | 파일 편집은 자동, 명령 실행 시 확인 | 기본 |
| `plan` | 어떤 변경도 안 함, 계획만 출력 | exec_mode `plan` 선택 시 |

UI의 **exec_mode**(auto_edit / plan / ask)는 별개로 mission 텍스트에 prefix를 붙이는 장치 ([missions.py:163-175](src/maestro/web/routes/missions.py#L163)).

---

## 9. 환경 변수 & 데이터 위치

### 환경변수

| 이름 | 기본 | 설명 | 누가 설정 |
|---|---|---|---|
| `WORKSPACE_DIR` | `./workspace` | 에이전트 cwd | Electron이 `%APPDATA%\maestro\workspace` 강제 |
| `DATA_DIR` | `./data` | SQLite 위치 | Electron이 `%APPDATA%\maestro\data` 강제 |
| `PYTHONUNBUFFERED` | — | stdout buffer 비활성 | Electron(=1) |
| `PYTHONUTF8` | — | Python UTF-8 mode | Electron(=1) — emoji·한글 인코딩 안전 |
| `PYTHONIOENCODING` | — | stdio 인코딩 | Electron(=utf-8) |
| `PLAN_NAME` | `MAX` | usage 응답에 표시 | 사용자 옵션 |
| `PLAN_MULTIPLIER` | `20x` | 동일 | 사용자 옵션 |
| `DAILY_LIMIT_USD` | `50` | 비용 알람 한도 | 사용자 옵션 |

### 데이터 경로 (Windows)
- `%APPDATA%\maestro\workspace\missions\` — 미션 마크다운 리포트 (`YYYYMMDD_HHMM_제목.md`)
- `%APPDATA%\maestro\workspace\` 그 외 폴더 — 에이전트가 만드는 모든 산출물
- `%APPDATA%\maestro\data\missions.db` — SQLite DB

---

## 10. DB 스키마

```sql
-- missions: 미션 한 줄당 한 행
CREATE TABLE missions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at  REAL    NOT NULL,           -- UNIX timestamp
  ended_at    REAL,                       -- NULL=running, 채워지면 종료
  mission     TEXT    NOT NULL,           -- 원본 사용자 입력
  model       TEXT,                       -- 사용된 메인 모델 (parser 모델)
  effort      TEXT,                       -- balanced/thorough/max
  success     INTEGER,                    -- 0/1 (NULL=in-flight)
  total_cost  REAL    DEFAULT 0,
  summary     TEXT                        -- mission_done의 summary
);

-- agent_results: 한 미션의 각 task 결과
CREATE TABLE agent_results (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  mission_id  INTEGER NOT NULL REFERENCES missions(id),
  task_id     TEXT    NOT NULL,
  agent       TEXT    NOT NULL,
  success     INTEGER NOT NULL,
  cost        REAL    NOT NULL,
  duration_ms INTEGER NOT NULL,
  content     TEXT,                       -- 에이전트 최종 텍스트
  artifacts   TEXT                        -- JSON array (생성된 파일 경로들)
);
```

**주요 쿼리** (`MissionStorage`):
- `get_today_stats()` — `WHERE date(started_at,'unixepoch')=date('now')` + `SUM(total_cost)`
- `recent_missions_since(cutoff)` — Dashboard 7일 차트용
- `recent_missions(limit, offset)` — History 페이지
- `total_cost()` — 전체 누적

---

## 11. Frontend UX · 단축키

### 슬래시 명령 (Mission 입력창)

| 명령 | 효과 |
|---|---|
| `/clear` | 현재 탭 로그·파이프라인·결과 초기화 |
| `/cancel` | 진행 중 미션 취소 |
| `/effort:balanced` `/effort:thorough` `/effort:max` | effort 즉시 변경 |
| `/model:opus` `/model:sonnet` `/model:haiku` | 모델 즉시 변경 |
| `/templates` | 저장된 템플릿 목록 표시 |
| `/tpl:N` | N번 템플릿을 입력창에 로드 |
| `/history` | 히스토리 페이지로 이동 |

### 키보드 단축키 (전역)

| 키 | 동작 |
|---|---|
| `Ctrl+T` | 새 미션 탭 |
| `Ctrl+W` | 현재 탭 닫기 (마지막 탭은 무시) |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | 탭 순환 |
| `Ctrl+L` | 현재 탭 로그 초기화 (=`/clear`) |
| `Ctrl+K` | 슬래시 명령 팔레트 즉시 열기 |
| `Ctrl+Shift+S` | 현재 입력을 미션 템플릿으로 저장 |
| `Ctrl+/` | 전역 미션 검색 모달 (SearchPalette) |
| `Ctrl+Shift+I` | DevTools (Electron 기본) |
| `↑` `↓` (입력창) | 프롬프트 히스토리 탐색 (최대 50개) |
| `@` (입력창) | 에이전트 이름 자동완성 드롭다운 |
| `/` (입력창 첫 글자) | 슬래시 명령 드롭다운 |

### 페이지 메뉴

1. **대시보드 (`/`)** — 통계 타일 4개 + 3D 에이전트 씬 + 활성 미션 라이브 카드 + 7일 비용 차트 + 최근 미션 그리드 (10초/4초 polling)
2. **명령 입력창 (`/mission`)** — 다중 탭 터미널 UX. 좌측 로그, 우측 파이프라인 사이드바
3. **히스토리 (`/history`)** — DevExtreme DataGrid + 상세 popup. lazy 로드
4. **에이전트 (`/agents`)** — 15종 카드, 도메인 필터, 직접 실행 popup, disabled 토글. lazy
5. **비용 현황 (`/usage`)** — 오늘 비용·plan·한도·리셋까지 시간. 5분 polling. lazy

---

## 12. 빌드 · 배포

### 개발 실행
```powershell
# 백엔드 단독
cd C:\Users\kanz9\projects\maestro
$env:PYTHONUTF8="1"; $env:PYTHONIOENCODING="utf-8"
poetry run maestro-web --host 127.0.0.1 --port 8000

# 프론트엔드 dev server (port 3000, /api → :8000 proxy)
cd frontend && npm run dev

# 또는 Electron 통합 실행 (백엔드 자동 spawn)
cd electron && npm start
```

### 프로덕션 빌드
```powershell
# 1. frontend dist 갱신 (백엔드가 정적 서빙)
cd frontend && npm run build         # → frontend/dist/

# 2. (선택) 백엔드 단독 배포 시
poetry build                          # → dist/*.whl

# 3. Electron 인스톨러
cd electron && npm run build          # → dist-electron/MAESTRO Setup x.x.x.exe (NSIS)
```

### 배포 산출물
- `dist-electron/MAESTRO Setup *.exe` — NSIS 인스톨러 (사용자 더블클릭 설치)
- `dist-electron/win-unpacked/MAESTRO.exe` — 압축 풀린 휴대용 빌드
- 백엔드는 `extraResources`로 함께 묶임 ([electron/package.json:37-43](electron/package.json#L37))

---

## 13. 트러블슈팅 (실제 겪은 사례)

### A. 백엔드 변경이 반영 안 됨
**증상**: missions.py를 수정했는데 동작 안 함.
**원인**: Electron preCheck가 옛 백엔드(이전에 떠 있던 python.exe)에 붙어버림 ([main.js:96-107](electron/main.js#L96)).
**해결**:
```powershell
Get-Process python | Where-Object { (Get-CimInstance Win32_Process -Filter "ProcessId=$($_.Id)").CommandLine -match 'maestro-web' } | Stop-Process -Force
# 그 다음 MAESTRO 다시 실행
```

### B. UnicodeEncodeError: cp949 codec can't encode emoji
**원인**: Windows 한국어 로케일의 sys.stdout이 cp949. structlog가 `print(message, file=stdout)` 호출 시 비-BMP 문자(🧾 등) 인코딩 실패. 같은 탭에서 이전 응답이 prefix로 다음 미션에 합쳐지면서 폭발.
**해결**: 두 겹 방어 적용 완료
- [main.py:10-17](src/maestro/web/main.py#L10) — `sys.stdout/stderr.reconfigure("utf-8", errors="replace")`
- [electron/main.js:46-47](electron/main.js#L46) — spawn env에 `PYTHONUTF8=1`, `PYTHONIOENCODING=utf-8`

### C. Electron이 Node 모드로 실행됨 (`app is undefined`)
**원인**: 부모 프로세스의 `ELECTRON_RUN_AS_NODE=1` 환경변수가 누수.
**해결**: 셸에서 `Remove-Item Env:\ELECTRON_RUN_AS_NODE` 후 실행. main.js 첫 줄에 `delete process.env.ELECTRON_RUN_AS_NODE`가 있지만, **이미 Node 모드로 진입한 후라 늦음** — 환경변수를 사전에 제거하는 것이 정답.

### D. parser가 JSON 응답을 받았지만 schema가 어긋남
**증상**: `'str' object has no attribute 'get'` AttributeError.
**원인**: 짧거나 모호한 mission에 LLM이 `{"phases":["hi"]}` 같은 응답을 반환.
**해결**: [parser.py:202-241](src/maestro/commander/parser.py#L202)에 `isinstance` 검증 4단계 추가 → schema 불일치 시 `_fallback_graph(mission)`로 graceful 우회.

### E. WebSocket 첫 이벤트 받자마자 끊김
**원인**: `_send_loop` 안 `ws.send_json(event)`이 예외를 던지면 외부 `except: pass`로 silent하게 사라짐.
**해결**: [missions.py:248-264](src/maestro/web/routes/missions.py#L248)에서 try/except 보강, `ws_send_failed`/`ws_handler_error` 구분 로깅.

---

## 14. 확장 포인트

### 새 에이전트 추가 (4단계)
1. `src/maestro/agents/{dev|invest}/__init__.py`에 system_prompt 상수 추가
2. `src/maestro/agents/registry.py`의 `AGENT_REGISTRY`에 `Agent(...)` 등록
3. (필요 시) `frontend/src/features/mission/useMissionDropdown.ts`의 `AGENT_NAMES`에 추가 — `@자동완성` 노출
4. (필요 시) `frontend/src/pages/Dashboard.tsx`의 `AGENT_META`에 색·아이콘 정의

### 새 슬래시 명령 추가
1. `useMissionDropdown.ts`의 `SLASH_COMMANDS` 배열에 `{cmd, desc}` 추가
2. `MissionControl.tsx`의 `submit()` 안의 `if (text.startsWith('/'))` 분기에 처리 추가

### 새 WebSocket 이벤트 타입 추가
1. 백엔드: `commander.py` 또는 다른 곳에서 `await on_event({"type":"foo", ...})`
2. `frontend/src/api/client.ts`의 `WsEvent` 유니언에 새 타입 추가
3. `MissionControl.tsx`의 `handleEvent`에 case 추가

### 새 라우터 추가
1. `src/maestro/web/routes/foo.py` 작성 + `init()` 함수 노출
2. `src/maestro/web/main.py`에서 `from .routes import foo as foo_route` + `app.include_router(foo_route.router)` + `foo_route.init(...)`

---

## 15. 기술 스택 표

| 영역 | 핵심 라이브러리 (버전) |
|---|---|
| 백엔드 | fastapi ^0.115, uvicorn ^0.48, structlog ^25.4, aiosqlite ^0.21, pydantic ^2.11, anthropic ^0.40.0, **claude-agent-sdk ^0.2.87** |
| 시장 데이터 | pykrx, yfinance, pyupbit, vectorbt (선택) |
| 프론트엔드 | react 18.3, vite 6.0, typescript 5.6, react-router-dom 6.28, devextreme 24.2, @react-three/fiber 8.17, three 0.184 |
| Electron | electron ^32, electron-builder ^25, archiver, dotenv |
| 데이터 | SQLite (aiosqlite), JSON 컬럼 |
| 빌드 | Poetry (Python), npm (TS), electron-builder (NSIS x64) |
| 인증 | Anthropic MAX 계정 (claude CLI subprocess) |

---

## 부록 A. 자주 쓰는 명령 모음

```powershell
# 8000 포트 점유 확인
Get-NetTCPConnection -LocalPort 8000 | Where-Object State -eq 'Listen'

# 백엔드 stdout 실시간 보기 (poetry로 직접 띄울 때)
cd C:\Users\kanz9\projects\maestro
$env:PYTHONUTF8="1"; poetry run maestro-web --host 127.0.0.1 --port 8000

# DB 조회
sqlite3 "$env:APPDATA\maestro\data\missions.db" "SELECT id, mission, success, total_cost FROM missions ORDER BY id DESC LIMIT 10"

# 최근 리포트 폴더 열기
explorer "$env:APPDATA\maestro\workspace\missions"
```

## 부록 B. 참고 링크

- [claude-agent-sdk (Anthropic 공식)](https://github.com/anthropics/claude-agent-sdk-python)
- [Anthropic API 문서](https://docs.anthropic.com/)
- [DevExtreme React 컴포넌트](https://js.devexpress.com/Documentation/Guide/React_Components/)
- [react-three-fiber](https://docs.pmnd.rs/react-three-fiber)
- [FastAPI WebSocket](https://fastapi.tiangolo.com/advanced/websockets/)
