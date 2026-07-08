# CLAUDE.md — MAESTRO 멀티 에이전트 시스템 재구성 프로젝트

> 이 파일은 모든 Agent Team 팀원이 공유하는 가이드다. 프로젝트 루트에 두고 모든 작업의 1차 참조 문서로 사용한다.
> **현재 시스템 전체 구조는 [`SYSTEM_OVERVIEW.md`](./SYSTEM_OVERVIEW.md)를 먼저 읽을 것** — 아키텍처·파일 인벤토리·에이전트 22종·DB·API·함정 모음이 한 파일에 정리돼 있다.
> 변경 이력은 [`PHASE_HISTORY.md`](./PHASE_HISTORY.md). (구 `docs/archive/ARCHITECTURE*.md`는 v1 시절 문서 — 역사 참고용.)

---

## 프로젝트 개요

**MAESTRO** (Multi-Agent Execution, Synthesis & Task Routing Orchestrator — 구 명칭 AgentTower, 2026-06-11 리브랜딩)는 자연어 미션을 LLM 에이전트 28종(라우터 1 + 오케스트레이터 4 + 워커 23, v3 재설계 2026-06-13)으로 자동 분해·실행하는 웹앱이다. FastAPI 백엔드 + React/Vite 프론트엔드 + SQLite 로컬 저장. UI는 Edge 앱 모드 런처(`launcher/`)로 진입하며 Electron wrapper는 2026-06-12 제거됨(`../_archive/electron_backup.zip` 보존). v1의 4대 약점(commander SPOF · 에이전트 직접 호출 · 단일 미션 동시성 · trace 부재)은 **MessageBus + AgentProtocol + Telemetry + 동시 미션** v2 재구성(Phase 1~5)으로 해소 완료.

목표 아키텍처는 ARCHITECTURE_TO_BE.md 참고. 마이그레이션은 5개 Phase로 진행하며 각 Phase는 독립적으로 롤백 가능해야 한다.

---

## 아키텍처 원칙

1. **외부 계약은 절대 깨지지 않는다.** HTTP 엔드포인트 8개, WebSocket 13개 이벤트 타입, DB 기존 컬럼은 유지. 새 컬럼·새 이벤트·새 엔드포인트는 추가 허용 (단, 기존 클라이언트와 호환).
2. **단방향 의존성**: `routes → mission_runner → commander/* → core/* → agents/registry`. 역방향 import 금지.
3. **에이전트 간 직접 호출 금지**: 모든 에이전트 협업은 `MessageBus` 또는 `ContextBus`(데이터 전달) 경유.
4. **모든 에이전트는 `AgentProtocol`을 구현**한다 (`core/protocols.py`). 새 LLM 어댑터는 protocol 충족만 하면 됨.
5. **외부 의존성(LLM, 시장 데이터)은 어댑터 계층 뒤로 격리**: `core/claude.py`, `core/quotes.py`, `core/news.py`. 비즈니스 로직에서 직접 SDK 호출 금지. (구 `tools/` 패키지는 실행 경로 미연결 죽은 코드로 2026-06-12 제거 — `tools_backup.zip`)
6. **에이전트 추가 시 commander 코드 수정 없어야 함**: `agents/registry.py`와 `commander/context_bus.py`의 데이터 룰만 수정.
7. **설정 단일화 (2026-07-05)**: DB 경로·LLM API 링크·봇 토큰·증권 API 키 등 모든 연결 정보는 마스터 파일 `config/master.env` 하나 + `core/config.py` getter로만 접근. 코드에서 `os.getenv` 직접 호출 금지 (예외: `config.py` 자신, `ProgramFiles` 류 Windows 시스템 경로). LLM 공급자 전환도 마스터 파일의 `LLM_PROVIDER=claude_cli|internal`로만 — `internal`은 사내 OpenAI 호환 API를 `core/internal_llm.py` 어댑터로 호출.

---

## 파일 소유권 규칙 (필수)

**1인1파일 원칙**: 동시 작업 시 같은 파일을 두 사람이 동시에 편집하면 머지 충돌·로직 손실. 다음 매핑을 따른다.

| 영역 | 소유 파일 (담당자가 책임) |
|---|---|
| **공유 계약** (한 명만 수정) | `core/protocols.py`, `core/bus.py` topic 상수, `web/schemas.py` |
| **Commander 분해** | `commander/run.py`, `commander/dag.py`, `commander/scheduler.py`, `commander/context_bus.py`, `commander/risk_gate.py`, `commander/save_report.py` |
| **Application Layer** | `web/mission_runner.py`, `web/routes/missions.py` |
| **Observability** | `core/telemetry.py`, `web/main.py`(structlog setup) |
| **Storage / Migration** | `core/storage.py`, `migrations/*.sql`, `migrations/runner.py` |
| **Agent Registry** | `agents/registry.py` |
| **Frontend** | `frontend/src/**` (UI 전체) |
| **실행/배포** | `build/**`, `launcher/**` (Edge 런처 — Electron은 2026-06-12 제거) |
| **검증 스크립트** | `build/verify_*.py` (별도 `tests/` 디렉터리 없음) |

- 공유 계약 파일(`protocols.py`, schemas, topic 상수)은 **타입 추가 또는 새 토픽 추가 시에만** 수정. 기존 시그니처 변경은 PR 전 broadcast.
- 경계가 모호하면 작업 시작 전 Lead에게 확인 (덮어쓰기 충돌 방지).

---

## 코딩 표준

### Python (백엔드)

- Python ≥ 3.12. 모든 새 함수에 type hint 필수.
- 비동기 IO: `asyncio`. 동기 블로킹 호출은 `asyncio.to_thread()`로 격리.
- 데이터 모델: `pydantic` (입출력), `dataclass`(내부). pydantic은 schemas.py·protocols.py에만.
- 로깅: `structlog` 사용. **emoji/유니코드 안전**: 백엔드 진입점에서 `sys.stdout.reconfigure("utf-8", errors="replace")` 이미 적용됨 ([web/main.py:10-17](src/maestro/web/main.py#L10)).
- 로그 레벨 가이드:
  - `debug` — LLM 내부 turn, 토큰 단위
  - `info` — phase 단위 이벤트 (mission_start, agent_done)
  - `warning` — 예상 가능한 폴백 (parser_schema_fallback)
  - `error` — 예외, traceback 포함
- **로그 최소화**: 한 미션당 100줄을 넘기지 않을 것 (에이전트 컨텍스트 오염).

### TypeScript (frontend)

- React 18 functional + hooks. class component 금지.
- 상태 관리: 기존 3개 Context (`ThemeContext`, `ActiveMissionsContext`, `MissionTabsContext`) 그대로. 외부 라이브러리(Zustand/Redux) 도입 금지.
- localStorage 접근: `frontend/src/lib/storage.ts` 헬퍼만 사용. 직접 `localStorage.getItem` 금지.
- 스타일: `frontend/src/styles/tokens.css`의 변수 사용. 새 색·간격 토큰은 토큰 파일에 먼저.

### 일반

- 한 함수 50줄 이내. 넘어가면 분해.
- 매직 넘버 금지. 상수로.
- 주석은 "왜"만. "무엇"은 코드로 드러나야.

---

## 절대 변경 금지 (외부 계약)

다음 영역은 Phase 2~5 동안 절대 깨면 안 됨:

- **HTTP 엔드포인트 8개**: `/api/missions` (POST/GET/GET-by-id/DELETE-cancel), `/api/agents`, `/api/stats`, `/api/usage`, `/api/agents/{name}/run` — 시그니처·응답 schema 동일
- **WebSocket 이벤트 13개**: `parsing`, `graph`, `graph_updated`, `phase_start`, `agent_start`, `agent_progress`, `agent_done`, `risk_retry`, `replanned`, `mission_done`, `report_saved`, `error`, `cancelled` — 페이로드 키 동일
- **DB 기존 컬럼**: `missions`/`agent_results` 기존 컬럼 이름·타입·의미 동일 (새 컬럼은 추가 가능)
- **워크스페이스/데이터 경로**: `%APPDATA%\maestro\{workspace,data}\` 그대로
- **claude-agent-sdk 인증 방식**: MAX 계정 CLI subprocess가 기본값. 상용(Anthropic) API 키 직접 사용 금지. 단, `config/master.env`의 `LLM_PROVIDER=internal`로 사내 LLM API 전환은 허용 (2026-07-05 사내 전환 준비 — 도구 실행 없는 텍스트 전용 경로).

위 영역을 깨야만 풀 수 있는 작업이면 Lead에게 보고 후 별도 메이저 버전 분기 결정.

---

## 테스트 요구사항

- 모든 commander/* 모듈은 단위 테스트 1개 이상.
- 통합 테스트는 `MockAgent`(`AgentProtocol` 구현)로 LLM 없이 commander 전체 흐름 검증.
- 회귀: 진단 스크립트(`C:\Users\kanz9\AppData\Local\Temp\diagnose_mission_ws.py` 변형) — emoji 포함 mission으로 `parsing → graph → agent_start → agent_done → mission_done` 13 이벤트 시퀀스 통과 필수.
- DB 마이그레이션은 단계별로 롤백 SQL을 함께 보유.

---

## 작업 방식

1. **변경 전 ARCHITECTURE.md / ARCHITECTURE_TO_BE.md / 본 CLAUDE.md를 한 번 훑는다.**
2. 코드 수정 전 영향 받는 파일 목록과 외부 계약 영향을 점검 (분석 우선).
3. 비등가 교체 금지 — 점진적 마이그레이션. 한 Phase 안에서 두 가지 큰 변경을 섞지 않는다.
4. 막히면 임시 추적 코드를 박는 대신 Lead에게 보고. 임시 디버그 print는 PR 전 모두 제거.
5. 한 Phase 끝마다 회귀 검증 후 다음 Phase. Phase 사이에 항상 사용자 승인 검토.

---

## 트러블슈팅 빠른 참조 (실제 사례)

- **8000 포트 점유한 옛 백엔드에 새 코드가 반영 안 됨** → 작업관리자 또는 PowerShell로 `maestro-web` python 프로세스 종료 후 재기동 (`build/start_backend_service.ps1`이 멱등 재기동; 작업 스케줄러 워치독이 5분 내 자동 복구).
- **`UnicodeEncodeError: 'cp949'`** → Windows 한국어 로케일에서 stdout이 cp949. 진입점에서 UTF-8 reconfigure 적용됨 ([web/main.py](src/maestro/web/main.py)).
- **parser가 schema 안 맞는 응답** → `parser.py`의 isinstance 4단계 검증으로 `_fallback_graph(mission)` 우회. 폴백 발생 시 `parse_schema_*` 경고 로그.

자세한 내용은 [ARCHITECTURE.md §13 트러블슈팅](./ARCHITECTURE.md#13-%ED%8A%B8%EB%9F%AC%EB%B8%94%EC%8A%88%ED%8C%85-%EC%8B%A4%EC%A0%9C-%EA%B2%AA%EC%9D%80-%EC%82%AC%EB%A1%80) 참고.

---

## 마이그레이션 Phase 현재 상태

- ✅ **Phase 0 (현황 분석)**: 완료 — [ARCHITECTURE.md](./ARCHITECTURE.md) 작성됨
- ✅ **Phase 1 (구조 분해 + 인터페이스 신설)**: 완료 — protocols/bus/telemetry + commander 분해
- ✅ **Phase 2 (Bus 활성화 + ContextBus 데이터화)**: 완료
  - `commander/emitter.py`로 Commander가 `on_event` 직접 호출 대신 Bus 경유로 전환
  - `web/ws_forwarder.py`가 bus subscriber로 WS 송신 책임 분리
  - `data/context_routes.json`으로 `AUTO_CONTEXT_MAP` 외부화 — 새 에이전트 추가 시 commander 코드 무수정
- ✅ **Phase 3 (DB v2 마이그레이션 + trace 전파)**: 완료
  - `migrations/runner.py`가 lifespan에서 활성화, `v2_trace.sql` 자동 적용 (schema_migrations 테이블로 idempotent)
  - `missions.trace_id` + `agent_results.{trace_id, span_id, parent_task_id}` 컬럼 추가
  - 기존 데이터 `legacy_*`로 자동 backfill (무중단)
  - `AgentResult`에 trace/span 필드, `_run_task`에서 `new_span_id()` 발급 후 `dataclasses.replace`로 주입
- ✅ **Phase 4 (성능·정리)**: 완료
  - `mission_runner._MAX_CONCURRENT` 기본값 4 (환경변수로 override) — 동시 미션 자원 폭주 차단
  - 모듈 수준 LRU parser cache (`commander/parser_cache.py`, max_size=64, TTL=30분) — 같은 mission+model 재실행 시 LLM 호출 생략 (12s → 30ms)
  - `EventEmitter`의 legacy `on_event` 경로 dead-code 제거 (bus 단일 publisher)
- ✅ **Phase 5 (frontend trace 뷰 + parent_task_id 채움 정책)**: 완료
  - Phase 1~4 리뷰 버그 4건 수정 (fast path permission_mode 소실 · 신규 DB 마이그레이션 충돌 · report_saved WS 유실 · 예외 경로 trace 미주입) — 상세는 PHASE_HISTORY.md §10.1
  - `parent_task_id` 채움 정책 확정: 오케스트레이터 확장 sub-task → 오케스트레이터 task id, risk repair task → 거부한 risk_manager task id
  - `migrations/v3_task_timing.sql` — `agent_results.started_at` 추가 (timeline용)
  - `GET /api/missions/{id}/trace` 엔드포인트 신설 + `frontend/src/components/TraceTimeline.tsx` (History 상세 팝업 내 gantt/tree)
  - 검증 스크립트: `build/verify_phase5.py`(마이그레이션 4시나리오) · `build/verify_commander.py`(Mock 기반 commander 회귀)
- ⬜ **Phase 6 (선택, 미시작)**: OpenTelemetry export (OTLP → Jaeger/Tempo)

각 Phase 끝마다 본 CLAUDE.md의 위 체크박스 업데이트.
