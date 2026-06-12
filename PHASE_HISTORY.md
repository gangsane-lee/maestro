# PHASE_HISTORY.md — MAESTRO v1 → v2 마이그레이션 단일 참조

> **명칭 이력 (2026-06-11)**: 구 명칭 **AgentTower** → **MAESTRO** (Multi-Agent Execution, Synthesis & Task Routing Orchestrator)로 전면 리브랜딩.
> - 패키지: `agent_tower` → `maestro` · CLI: `agent-tower(-web/-telegram)` → `maestro(-web/-telegram)`
> - 프로젝트 위치: `C:\Users\kanz9\projects\agent-tower` → `C:\Users\kanz9\Desktop\code\maestro`
> - userData: `%APPDATA%\agent-tower` → `%APPDATA%\maestro` — electron/main.js의 `migrateLegacyUserData()`가 첫 실행 시 기존 workspace/data를 자동 이동
> - 본 문서의 과거 Phase 기록 속 "MAESTRO" 표기는 당시 AgentTower 시절의 작업을 가리킨다.

> **다음 리팩토링/개발 시작 전에 이 문서만 읽으면 5분 내에 현재 구조를 파악할 수 있게 정리한 압축 기록.**
> 함께 보는 문서:
> - [`CLAUDE.md`](./CLAUDE.md) — 작업 규칙·파일 소유권·코딩 표준
> - [`ARCHITECTURE.md`](./ARCHITECTURE.md) — AS-IS 전체 (마이그레이션 전 v1)
> - [`ARCHITECTURE_TO_BE.md`](./ARCHITECTURE_TO_BE.md) — TO-BE 목표 청사진
>
> 본 문서는 위 3종이 다 설명하지 않는 **"실제로 무엇이 어떻게 바뀌었고, 지금 코드 어디에 있는가"** 를 한 곳에 모은다.

---

## 0. 5분 요약

| 축 | v1 (AS-IS) | v2 (현재) | 해결 Phase |
|---|---|---|---|
| commander.py | 627줄 SPOF | ~300줄 슬림 컨트롤러 + 분해된 5개 모듈 | Phase 1 |
| 에이전트 협업 | Commander가 `on_event` 직접 호출 | `MessageBus` publish/subscribe | Phase 2 |
| 컨텍스트 라우팅 | 코드 하드코드 (`_AUTO_CONTEXT_MAP` dict) | `data/context_routes.json` 외부화 | Phase 2 |
| WS 송신 책임 | Commander 안에 박힘 | `WSForwarder` (Bus subscriber) | Phase 2 |
| Trace | 없음 | `trace_id` (미션) + `span_id` (태스크) DB 컬럼 + contextvars 전파 | Phase 3 |
| 동시 미션 | 단일 (`Semaphore(999)` stub) | `Semaphore(4)` 활성, 환경변수 override 가능 | Phase 4 |
| Parser 캐싱 | 없음 — 같은 mission도 매번 LLM 호출 | 모듈 싱글톤 LRU+TTL (max=64, TTL=30분), 12s → 30ms | Phase 4 |
| Legacy `on_event` 분기 | EventEmitter 안에 dead code | 제거 (Bus 단일 publisher) | Phase 4 |
| `parent_task_id` | 컬럼만 존재, 항상 NULL | 오케스트레이터 확장·risk repair에서 자동 채움 | Phase 5 |
| task 실행 시각 | duration_ms만 기록 | `agent_results.started_at` (v3) — timeline 렌더링 가능 | Phase 5 |
| trace 시각화 | 없음 | `GET /api/missions/{id}/trace` + History 팝업 timeline | Phase 5 |

**외부 계약 100% 불변**: 기존 HTTP 엔드포인트 8개 · WebSocket 이벤트 13개 · DB 기존 컬럼 · `%APPDATA%\maestro\{workspace,data}\` 경로 · MAX CLI 인증 방식 모두 그대로. (Phase 5에서 `GET /api/missions/{id}/trace` 엔드포인트 1개 *추가* — 기존 계약 무변경.)

> **Phase 5 직전 리뷰에서 수정된 Phase 1~4 버그 4건은 §10.1 참고.**

---

## 1. 디렉토리 인벤토리 (v2 완성 상태)

각 줄 끝의 `[P#]`는 해당 파일이 도입·수정된 Phase. 표기 없는 파일은 v1부터 존재.

```
maestro/
├── CLAUDE.md                                    프로젝트 규칙 (작업 시 1차 참조)
├── ARCHITECTURE.md                              AS-IS 청사진
├── ARCHITECTURE_TO_BE.md                        TO-BE 청사진
├── PHASE_HISTORY.md                             ← 본 문서
└── src/maestro/
    ├── core/
    │   ├── protocols.py        [P1]             AgentProtocol · MessageBus · Span · AgentInput · AgentOutput
    │   ├── bus.py              [P1]             InProcessMessageBus · TOPIC_* 13종 · default_bus · subscribe_all
    │   ├── telemetry.py        [P1]             bind_context · new_trace_id · new_span_id · configure_structlog
    │   ├── models.py           [P3 수정]        AgentResult에 trace_id/span_id/parent_task_id 추가
    │   ├── storage.py          [P3 수정]        agent_results INSERT 11컬럼으로 확장 · missions에 trace_id 저장
    │   ├── claude.py                            ClaudeClient (MAX CLI 어댑터, MAX 계정 인증)
    │   ├── context.py                           summarize_result (에이전트 결과 요약 유틸)
    │   └── retry.py                             재시도 데코레이터
    ├── commander/
    │   ├── commander.py        [P1/P2/P3/P4/P5] 슬림 컨트롤러 (627 → ~300줄). `_emit(emitter, …)` 단일 경로.
    │   │                                        phase 병렬 실행(_run_phase, asyncio.gather)·risk repair·adaptive replan 포함
    │   ├── parser.py           [P4 수정]        캐시 통합 (cache.get → LLM call → cache.put)
    │   ├── parser_cache.py     [P4]             LRU+TTL, 모듈 싱글톤 `get_global_parser_cache()`
    │   ├── emitter.py          [P2/P4]          EventEmitter — Bus publish 전담, P4에서 legacy on_event 분기 제거
    │   ├── dag.py              [P1/P5 수정]     build_sub_phases (orchestrator JSON → Task[]) — P5: parent_task_id=prefix 설정
    │   ├── context_bus.py      [P2]             AUTO_CONTEXT_MAP — JSON 1차 + 하드코드 폴백
    │   ├── save_report.py      [P1]             save_report · summarize_mission
    │   └── router.py                            DEV/INVEST 도메인 분류 (heuristic)
    │   ※ (구 문서의 scheduler.py·risk_gate.py는 실재하지 않음 — 해당 책임은 commander.py 내부 메서드)
    ├── web/
    │   ├── main.py             [P1/P3 수정]    FastAPI app + lifespan에서 migrations.run_pending 호출
    │   ├── mission_runner.py   [P1/P4]          spawn_mission · semaphore(4) · trace_id 발급 · context bind
    │   ├── ws_forwarder.py     [P2]             make_ws_forwarder — bus → asyncio.Queue
    │   ├── ws.py                                WS 연결·큐 라이프사이클
    │   ├── schemas.py          [P5 수정]        Pydantic I/O 스키마 + TraceSpanSchema·MissionTraceSchema
    │   └── routes/
    │       ├── missions.py     [P1/P2/P3/P5]    POST/GET/DELETE 미션 + GET /{id}/trace · mission_done 후 tail drain
    │       ├── agents.py                        에이전트 목록·단발 실행
    │       ├── stats.py                         /api/stats
    │       └── usage.py                         /api/usage (Anthropic billing)
    ├── data/
    │   └── context_routes.json [P2]             9개 routing rule (DEV 4 + INVEST 5)
    ├── migrations/
    │   ├── runner.py           [P1 작성 / P3 활성화 / P5 수정]  statement 단위 적용 + duplicate column 내성
    │   ├── v2_trace.sql        [P3]             ALTER + index + legacy_* backfill UPDATE
    │   └── v3_task_timing.sql  [P5]             agent_results.started_at 추가 (timeline용)
    ├── agents/
    │   ├── registry.py                          AGENT_REGISTRY (15 종)
    │   ├── base.py · executor.py                에이전트 베이스·실행기
    │   ├── dev/                                 general · backend · frontend · database · devops · tester · code_reviewer · docs_writer
    │   └── invest/                              market_data · strategy · backtester · risk_manager · reporter
    ├── orchestrators/                           dev_orch · invest_orch
    ├── tools/                                   file_tools · market_tools · bash_tool
    ├── telegram/bot.py                          Telegram 알림 봇
    └── main.py                                  CLI 엔트리 (commander.run 직접 호출)
```

---

## 2. Phase 0 — 현황 분석 (출발점)

**v1의 4대 약점** (ARCHITECTURE.md §11):

1. `commander.py` 627줄 — 파싱·DAG 빌드·스케줄링·이벤트 송신·리포트 저장이 한 클래스에 모임 (SPOF)
2. 에이전트 직접 호출 — Commander 안에서 `_emit(on_event, …)` 하드 콜백 호출, 협업 패턴 부재
3. 단일 미션 동시성 — `MAX_CONCURRENT_MISSIONS` 기본값 `"999"` (사실상 무제한, 자원 보호 없음)
4. Trace 부재 — 미션·태스크·LLM 호출을 묶을 식별자 없음

**부차 약점**:
- `_AUTO_CONTEXT_MAP` 하드코드 — 새 에이전트 추가 시 commander 코드 수정 강제
- Parser 캐싱 없음 — 같은 mission도 매 호출마다 LLM call (1회 ~12초)
- WSEmit이 commander 안에 박힘 — 송신 책임 미분리

산출물: [`ARCHITECTURE.md`](./ARCHITECTURE.md) 515줄.

---

## 3. Phase 1 — 구조 분해 + 인터페이스 신설

**목표**: SPOF 깨고, 향후 Phase에서 사용할 계약을 미리 정의. 동작 변화 0.

### 3.1 신규 파일

| 경로 | 정의 |
|---|---|
| [`core/protocols.py`](src/maestro/core/protocols.py) | `AgentInput`(frozen dataclass) · `AgentOutput` · `AgentProtocol`(runtime_checkable) · `MessageBus` · `Span` · type alias `Event`/`EventHandler`/`Unsubscribe` |
| [`core/bus.py`](src/maestro/core/bus.py) | `InProcessMessageBus` (asyncio.Lock + defaultdict, fan-out gather, 핸들러 예외 swallow + `bus_handler_failed` 로그) · `TOPIC_*` 상수 13개 (외부 WS 이벤트와 1:1 동일 문자열) · `ALL_TOPICS` 튜플 · `subscribe_all()` · 모듈 변수 `default_bus` |
| [`core/telemetry.py`](src/maestro/core/telemetry.py) | `_ctx: ContextVar[dict]` · `bind_context(**kwargs)` (contextmanager, asyncio task별 격리) · `new_trace_id()` (`tr_…` 16자) · `new_span_id()` (`sp_…` 12자) · `_merge_telemetry` structlog processor · `configure_structlog()` |
| [`commander/dag.py`](src/maestro/commander/dag.py) | `build_sub_phases(phases_data, prefix)` — orchestrator JSON → `Task[]`, 잘못된 agent는 `general`로 폴백 |
| ~~`commander/scheduler.py`~~ | (정정) 별도 파일로 분리되지 않음 — phase 내 task 병렬 실행은 `commander.py:_run_phase`의 asyncio.gather가 담당 |
| [`commander/save_report.py`](src/maestro/commander/save_report.py) | `save_report(working_dir, result)` — `workspace/missions/{YYYYMMDD_HHMM}_{slug}.md` · `summarize_mission(client, working_dir, mission, results)` LLM 요약 |
| [`web/mission_runner.py`](src/maestro/web/mission_runner.py) | `issue_mission_id()` · `insert_draft_if_possible()` · `spawn_mission(mission_id, trace_id, bg_coro_factory)` · `MissionStartResult` · `_get_semaphore()` (lazy init in loop) |
| [`migrations/runner.py`](src/maestro/migrations/runner.py) | `schema_migrations` 테이블 + `vN_*.sql` 정규식 매칭 + 정렬·idempotent 적용 (P1 작성, P3 활성화) |

### 3.2 수정 파일

- [`commander/commander.py`](src/maestro/commander/commander.py): 627줄 → ~300줄. 분해된 모듈 호출, Commander 자체는 컨트롤러 역할만.
- [`web/routes/missions.py`](src/maestro/web/routes/missions.py): `_run_mission_bg` 인라인 → `mission_runner.spawn_mission` 호출. `bind_context(mission_id, trace_id)` 적용.
- [`web/main.py`](src/maestro/web/main.py): `configure_structlog()` 호출, lifespan에 `default_bus` 노출.

### 3.3 동작 변화

없음. `_MAX_CONCURRENT = 999` 유지, `bus.subscribe`는 아직 호출자 없음, `AgentProtocol`은 정의만.

---

## 4. Phase 2 — Bus 활성화 + ContextBus 데이터화

**목표**: Commander가 emit을 Bus 경유로 발행. WS 송신 책임 분리. 컨텍스트 라우팅을 JSON으로 외부화.

### 4.1 신규 파일

| 경로 | 정의 |
|---|---|
| [`commander/emitter.py`](src/maestro/commander/emitter.py) | `EventEmitter(bus, on_event=None)` — `emit(topic, event)` / `emit_event(event)`, `type` 키 자동 주입, `bus.publish` 단일 호출 |
| [`web/ws_forwarder.py`](src/maestro/web/ws_forwarder.py) | `make_ws_forwarder(queue) -> EventHandler` — 클로저로 큐 캡처해 `queue.put` 수행, 예외는 `ws_forwarder_drop` 경고 |
| [`commander/context_bus.py`](src/maestro/commander/context_bus.py) | JSON 로드 → 실패 시 `_FALLBACK_MAP` 폴백 · `_load_routes_from_json` (`_`로 시작하는 메타 키 필터링) · `AUTO_CONTEXT_MAP` 모듈 변수 · `INVEST_AGENTS` 5종 frozenset · `ORCHESTRATORS` · `downstream_agents(source_agent)` 헬퍼 |
| [`data/context_routes.json`](src/maestro/data/context_routes.json) | 9개 routing rule (backend → frontend·tester·code_reviewer 등) + `_comment` 메타 |

### 4.2 수정 파일

- [`commander/commander.py`](src/maestro/commander/commander.py):
  - `Commander.__init__`이 `bus: MessageBus | None`을 받음 (옵션, 기본 None — CLI 호환).
  - `_emit(on_event, …)` 13개 호출 → `_emit(emitter, …)` 단일 경로.
  - `_AUTO_CONTEXT_MAP` 하드코드 제거, `from .context_bus import AUTO_CONTEXT_MAP` import.
- [`web/routes/missions.py`](src/maestro/web/routes/missions.py):
  - 미션마다 `default_bus.subscribe_all(make_ws_forwarder(queue))` → forwarder 등록.
  - `finally:`에서 `unsubscribe()` 호출 — 미션 종료 시 누수 0.
  - `Commander(client=…, bus=default_bus, …)` 생성.

### 4.3 동작 변화

- WS 메시지 흐름: `Commander.run → emitter.emit → bus.publish → ws_forwarder → queue → ws.send_json`.
- WS 이벤트 13타입·페이로드는 그대로. 외부 계약 영향 0.
- `data/context_routes.json` 수정만으로 새 에이전트의 다운스트림 자동 라우팅 추가 가능 (commander 코드 수정 불필요).

### 4.4 검증

- emoji 미션 진단 — 13 이벤트 시퀀스 통과
- `bus_handler_failed` 로그 0
- `context_routes_loaded source=json entries=9` 한 줄 startup 로그

---

## 5. Phase 3 — DB v2 마이그레이션 + trace 전파

**목표**: 미션·태스크에 trace/span 식별자를 부여하고 DB에 영속. 기존 row는 무중단 backfill.

### 5.1 신규 파일

| 경로 | 정의 |
|---|---|
| [`migrations/v2_trace.sql`](src/maestro/migrations/v2_trace.sql) | `ALTER TABLE missions ADD COLUMN trace_id TEXT` · `agent_results`에 `trace_id`/`span_id`/`parent_task_id` 3컬럼 · `idx_agent_results_trace`/`idx_missions_trace` 인덱스 · 기존 row `UPDATE … SET trace_id = 'legacy_' \|\| id` |

### 5.2 수정 파일

- [`web/main.py`](src/maestro/web/main.py): lifespan에서 `await migrations.run_pending(db_path)` 호출 — 자동 적용 활성화.
- [`core/models.py:51-53`](src/maestro/core/models.py#L51-L53): `AgentResult`에 `trace_id` / `span_id` / `parent_task_id: str | None = None` 추가.
- [`core/storage.py`](src/maestro/core/storage.py):
  - `insert_mission_draft(... trace_id=None)` 시그니처에 trace_id 추가.
  - `agent_results` INSERT를 8컬럼 → 11컬럼으로 확장 (trace/span/parent).
- [`commander/commander.py`](src/maestro/commander/commander.py): `_run_task` 진입 시 `span_id = new_span_id()` 발급, `with bind_context(agent=…, task_id=…, span_id=span_id):` 묶음, 결과를 `dataclasses.replace(result, trace_id=…, span_id=span_id)`로 주입.
- [`web/mission_runner.py`](src/maestro/web/mission_runner.py): `spawn_mission`이 `new_trace_id()` 발급해 `bind_context(mission_id, trace_id)` — 이후 모든 구조화 로그에 두 필드 자동 부착.

### 5.3 동작 변화

- 신규 미션의 모든 로그에 `mission_id` + `trace_id` 자동 표시
- 신규 row의 trace/span 컬럼이 실제 값으로 채워짐
- 기존 row는 `trace_id = 'legacy_<id>'`로 backfill (앱 재기동만으로 무중단)
- `schema_migrations` 테이블에 `version=2`가 한 번만 INSERT 됨 — 다음 startup부터 `migration_applied` 로그 없음 (idempotent)

### 5.4 파급 — parent_task_id

Phase 3 시점에는 컬럼만 존재했고, **Phase 5에서 채움 정책 확정** (§10.2 참고).

---

## 6. Phase 4 — 성능 + 정리

**목표**: 동시 미션 자원 보호, 같은 mission 반복 호출 즉시 응답, dead code 제거.

### 6.1 신규 파일

| 경로 | 정의 |
|---|---|
| [`commander/parser_cache.py`](src/maestro/commander/parser_cache.py) | `_LRUCache[K,V]` 제네릭 (OrderedDict + asyncio.Lock + per-entry TTL) · `LRUParserCache(max=64, ttl=1800s)` (deepcopy on get/put로 caller 격리) · 모듈 변수 `_global_cache` · `get_global_parser_cache()` 헬퍼 |

### 6.2 수정 파일

- [`web/mission_runner.py:30-32`](src/maestro/web/mission_runner.py#L30-L32): `_MAX_CONCURRENT = int(os.environ.get("MAX_CONCURRENT_MISSIONS", "4"))` (999 → 4). `_wrapped()` 안 `if sem.locked(): logger.info("mission_runner_waiting", …)` 추가. `mission_runner_start` 로그에 `max_concurrent` 필드.
- [`commander/parser.py:159-186`](src/maestro/commander/parser.py#L159-L186): `MissionParser.__init__`에서 `self._cache = get_global_parser_cache()` — 싱글톤 참조. `parse()` 진입부에 `cached = await self._cache.get(mission, model_override)` → 히트 시 `parse_cache_hit` 로그 + 반환. 미스 시 `parse_cache_miss` 로그 + LLM 경로 + 성공 후 `cache.put` + `parse_cache_put` 로그.
- [`commander/emitter.py:28-49`](src/maestro/commander/emitter.py#L28-L49): `__slots__ = ("_bus",)` (on_event 슬롯 제거). `__init__`에서 `del on_event` (받기만 무시). `emit()`은 `bus.publish` 단일 호출.
- [`commander/commander.py`](src/maestro/commander/commander.py): `emitter = EventEmitter(self._bus)` (on_event 인자 안 넘김). `Commander.run(mission, on_event=None, …)` 시그니처는 유지하되 함수 시작에 `del on_event`.

### 6.3 동작 변화 — 측정값

| 항목 | Before | After |
|---|---|---|
| 같은 mission 두 번째 호출 `parsing → graph` | 12.56s (LLM) | **0.03s** (cache hit) |
| 5번째 미션 동시 제출 | 즉시 spawn (자원 폭주 위험) | `mission_runner_waiting` 후 sem 획득 대기 |
| EventEmitter 호출 경로 | `bus.publish` + `on_event(event)` 양쪽 | `bus.publish` 단일 |

### 6.4 캐시 싱글톤 — 함정과 해결

**실패 1차 시도**: `MissionParser.__init__`에서 `self._cache = LRUParserCache()`로 인스턴스 캐시 → 각 미션마다 `Commander.__init__`이 새 `MissionParser`를 만들기 때문에 캐시가 미션 간 공유되지 않음 (ROUND 2도 미스).

**해결**: `parser_cache.py` 모듈 수준 `_global_cache` 싱글톤 + `get_global_parser_cache()` 팩토리. `MissionParser.__init__`이 싱글톤을 참조.

```python
# parser_cache.py:94-101
_global_cache: LRUParserCache | None = None

def get_global_parser_cache() -> LRUParserCache:
    global _global_cache
    if _global_cache is None:
        _global_cache = LRUParserCache(max_size=64, ttl_seconds=1800.0)
    return _global_cache
```

로그에 `cache_id=id(self._cache)`를 박아 두어 ROUND 1·2의 id가 동일함을 확인 가능.

### 6.5 캐시 격리 (caller mutation 방지)

`cache.put`/`cache.get` 양쪽에서 `copy.deepcopy(graph)` — 캐시 안 객체와 호출자가 받는 객체가 완전 분리. caller가 `TaskGraph.phases`를 mutate해도 다음 히트 결과는 깨끗.

### 6.6 의도적으로 무시한 fallback 캐싱

`parse()`가 `_fallback_graph(mission)`을 반환하는 경로(스키마 위반·JSON parse 실패)는 캐시에 저장하지 않음 — 다음 호출 시 재시도 기회 보존.

---

## 7. 외부 계약 (Phase 1~4 동안 100% 불변)

다음은 Phase 5 이후에도 깨면 메이저 버전 분기 필요:

### 7.1 HTTP 엔드포인트 8개 (+ Phase 5 추가 1개)

- `POST /api/missions` (mission 시작)
- `GET /api/missions` (목록)
- `GET /api/missions/{id}` (상세)
- `GET /api/missions/{id}/trace` (Phase 5 신설 — trace timeline. 기존 8개와 별개의 *추가* 계약)
- `DELETE /api/missions/{id}/cancel` (취소)
- `GET /api/agents` (에이전트 메타)
- `POST /api/agents/{name}/run` (단발 실행)
- `GET /api/stats`
- `GET /api/usage`

### 7.2 WebSocket 이벤트 13개 (`/api/missions/{id}/ws`)

`parsing` · `graph` · `graph_updated` · `phase_start` · `agent_start` · `agent_progress` · `agent_done` · `risk_retry` · `replanned` · `mission_done` · `report_saved` · `error` · `cancelled`

각 이벤트의 `type` 필드와 payload 키는 v1과 동일. `bus.py:28-40`의 `TOPIC_*` 상수가 이 문자열에 대응.

### 7.3 DB 기존 컬럼

`missions`/`agent_results` v1 컬럼은 이름·타입·의미 모두 그대로. Phase 3에서 추가된 4컬럼(`missions.trace_id`, `agent_results.{trace_id, span_id, parent_task_id}`)은 모두 NULL 허용 — 기존 클라이언트 영향 0.

### 7.4 인증·경로

- claude-agent-sdk: MAX 계정 CLI subprocess. API 키 직접 사용 금지.
- 워크스페이스: `%APPDATA%\maestro\workspace\` (`WORKSPACE_DIR` env로 결정)
- DB: `{DATA_DIR}\missions.db` (파일명은 `missions.db` — 구 문서의 `maestro.db` 표기는 오기)

### 7.5 Commander 시그니처

```python
Commander(client, working_dir, bus=None).run(
    mission: str,
    on_event: EventCallback = None,   # Phase 4부터 무시되지만 받아는 줌
    run_options: RunOptions | None = None,
) -> MissionResult
```

CLI (`src/maestro/main.py`)는 `on_event` 없이 호출, `routes/missions.py`는 `on_event=None` 명시 전달. 두 호출자 모두 Phase 4 후에도 동작.

---

## 8. 데이터 흐름 — 한 미션의 라이프사이클 (v2)

```
[Client]
   │ POST /api/missions {mission: "…"}
   ▼
[routes/missions.py]
   │ mission_runner.issue_mission_id()  → mission_id
   │ mission_runner.new_trace_id()      → trace_id
   │ bus = InProcessMessageBus()        ← 미션별 전용 bus (default_bus 아님 — 미션 간 이벤트 격리)
   │ bus.subscribe_all(ws_forwarder(queue))   ← WS 송신 hook, finally에서 unsubscribe
   │ mission_runner.spawn_mission(mid, tid, bg_coro_factory)
   ▼
[mission_runner._wrapped]
   │ async with semaphore(4):               ← 동시 미션 보호
   │   with bind_context(mission_id, trace_id):    ← 로그 자동 부착
   │     await bg_coro_factory()
   ▼
[Commander.run]
   │ emitter = EventEmitter(bus)
   │ MissionParser.parse(mission)
   │   ├─ cache.get(mission, model) → hit이면 deepcopy 반환 (30ms)
   │   └─ miss면 LLM call → cache.put → TaskGraph
   │ emitter.emit("graph", {phases, mission_id, …})  → bus.publish
   ▼
[InProcessMessageBus.publish]
   │ subscribers["graph"] 병렬 호출
   ▼
[ws_forwarder] → queue.put(event)
   ▼
[ws.py _send_loop] → ws.send_json(event)  → 클라이언트

(이후 phase_start → agent_start → agent_done → mission_done 반복)
```

병렬 위치:
- **phase 안 task들**: `scheduler` (asyncio.gather)
- **bus subscribers**: `bus.publish` 내 gather (WS forwarder + 향후 추가 subscriber)
- **여러 미션**: semaphore N=4

격리 위치:
- **task별 context**: `bind_context`의 contextvars (asyncio task별 자동 격리)
- **cached TaskGraph**: `copy.deepcopy` (mutation 격리)

---

## 9. 다음 작업 시작 시 체크리스트

새 기능·리팩토링을 시작하기 전에 이 순서로 확인:

1. **계약 영향 확인** — §7 외부 계약 깨지지 않는가? 깨야만 풀린다면 Lead에게 보고.
2. **파일 소유 확인** — `CLAUDE.md §파일 소유권 규칙` 매트릭스 확인. 공유 계약 파일(`protocols.py`, `bus.py` topic 상수, `web/schemas.py`)은 추가만, 변경 금지.
3. **Phase에 끼워넣지 말 것** — Phase 1~4는 완료 상태. 새 작업은 Phase 5 또는 별도 작업으로 분류 (한 Phase 안에 큰 변경 두 가지 섞지 않기).
4. **회귀 검증 준비** — emoji 미션으로 13 이벤트 시퀀스 통과 가능한 진단 스크립트 (CLAUDE.md §테스트 요구사항).
5. **DB 마이그레이션이 필요하면**:
   - `migrations/vN_*.sql` (N은 다음 정수) 신규 작성
   - 기존 데이터 backfill을 같은 SQL에 포함
   - 롤백 SQL 별도 보관
   - `migrations/runner.py`는 손대지 말 것 (idempotent 보장됨)
6. **새 에이전트 추가 시**:
   - `agents/registry.py`에 등록
   - `data/context_routes.json`에 라우팅 룰 추가 (commander 코드 무수정)
   - `commander/context_bus.py`는 손대지 말 것
7. **새 WS 이벤트 추가 시**:
   - `core/bus.py`에 `TOPIC_<NAME>` 상수 추가 + `ALL_TOPICS` 튜플 갱신
   - 페이로드 스키마는 frontend와 협의 필수
8. **새 에이전트 어댑터 (LLM 백엔드) 추가 시**:
   - `core/protocols.py:AgentProtocol` 충족
   - `core/claude.py` 패턴 참고 (외부 SDK는 어댑터 계층 뒤로)
9. **백엔드 재기동 절차**: PowerShell 작업관리자로 `maestro-web` 종료 → Electron 재실행. preCheck가 살아있는 backend에 자동 연결됨 (`electron/main.js:96`).
10. **로그 가시화**: 새 코드는 `mission_id`/`trace_id`가 자동으로 붙는 `structlog.get_logger()` 사용. `bind_context` 안에 있는 한 명시 불필요.

---

## 10. Phase 5 — 완료 (리뷰 수정 + trace 완성)

### 10.1 Phase 1~4 리뷰에서 발견·수정된 버그 4건

| # | 버그 | 수정 |
|---|---|---|
| 1 | **fast path가 `permission_mode` 소실** — `commander.run`이 fast path에서 `RunOptions`를 재생성하며 `permission_mode`를 빼먹어, `allow_all=False`(acceptEdits) 요청도 기본값 `bypassPermissions`로 실행 (보안 결함) | `dataclasses.replace(run_options, model_override=route.model)`로 전체 옵션 보존 ([commander.py](src/maestro/commander/commander.py)) |
| 2 | **신규 DB에서 마이그레이션 영구 실패** — `storage._DDL`이 v2 trace 컬럼을 포함한 채 CREATE TABLE → `v2_trace.sql`의 ALTER가 duplicate column으로 실패 → `schema_migrations` 미기록 → v3+ 전부 차단 | ① `_DDL`을 v1 스키마로 환원 (새 컬럼은 마이그레이션 전담) ② `runner.py`를 statement 단위 적용 + `duplicate column name`만 skip하는 내성 모드로 변경 — 과거 결함 DDL로 생성된 DB도 자동 복구 |
| 3 | **`report_saved` WS 이벤트 영구 유실** — `_send_loop`가 `mission_done` 송신 후 즉시 종료하는데 commander는 그 *뒤에* `report_saved`를 발행 | `mission_done` 후 `_drain_tail()`로 최대 5초 후행 이벤트 drain (`report_saved` 수신 시 즉시 종료) |
| 4 | **예외 경로 AgentResult에 trace 미주입** — `_run_phase`의 exception 폴백 result에 trace_id/span_id 없음 + CLI(`main.py`)는 마이그레이션 미실행·trace 미발급 | 폴백 result에 `trace_id`/`parent_task_id` 주입. CLI도 `run_pending()` 호출 + `new_trace_id()` 발급 + `bind_context` + trace 필드 저장 |

### 10.2 parent_task_id 채움 정책 (확정)

`Task.parent_task_id` 필드 신설 → `_run_task`가 `dataclasses.replace`로 `AgentResult`에 전사 → DB 저장.

| 발생 경로 | parent_task_id 값 |
|---|---|
| 오케스트레이터 확장 sub-task (`dag.build_sub_phases`) | 오케스트레이터의 task id (= prefix) |
| risk repair task (`_build_risk_repair_phases`) | REJECTED를 내린 risk_manager의 task id |
| 파서가 만든 일반 task / fast path | `NULL` (root span) |

### 10.3 task 실행 시각 — v3 마이그레이션

- [`migrations/v3_task_timing.sql`](src/maestro/migrations/v3_task_timing.sql): `agent_results.started_at REAL` 추가
- `AgentResult.started_at` — `executor.run` 진입 시 `time.time()` 기록
- 기존 row는 NULL — frontend는 NULL이면 duration 상대 막대로 폴백

### 10.4 trace API + frontend timeline

- `storage.get_mission_trace(mission_id)` — 미션 trace_id + span 목록 (task_id/agent/success/cost/duration_ms/span_id/parent_task_id/started_at)
- `GET /api/missions/{id}/trace` → `MissionTraceSchema` ([routes/missions.py](src/maestro/web/routes/missions.py))
- [`frontend/src/components/TraceTimeline.tsx`](frontend/src/components/TraceTimeline.tsx) — parent_task_id 트리 정렬(들여쓰기) + started_at 기반 gantt 바. History 상세 팝업의 "실행 타임라인" 섹션에 통합
- 외부 라이브러리 추가 없음 (CSS만)

### 10.5 검증 (모두 통과)

- `build/verify_phase5.py` — 마이그레이션 4시나리오: 신규 DB / v1 DB backfill / 결함 DDL DB 복구 / trace round-trip
- `build/verify_commander.py` — MockClient로 LLM 없이: 이벤트 시퀀스(parsing→graph→…→graph_updated→mission_done→report_saved) · 오케스트레이터 확장 sub-task의 parent_task_id 전파 · trace/span/started_at 주입 · fast path permission_mode 보존 · parser 캐시 hit
- `python -m compileall` + `npm run build` (tsc 포함) 통과

### 10.6 미착수 (Phase 6 후보)

| 항목 | 내용 |
|---|---|
| (선택) OpenTelemetry export | structlog → OTLP exporter로 외부 trace 백엔드(Jaeger/Tempo) 송신. trace_id/span_id 포맷을 OTel 표준에 맞추는 변환 필요 |

### 새 작업 분류 가이드

본 v2 완성 이후 자주 등장할 작업 유형 — Phase 5와 무관하게 시작 가능:

- **새 에이전트 추가** → §9 6번 절차. 에이전트 디렉토리(`dev/` 또는 `invest/`) + `registry.py` + JSON 1줄
- **새 LLM 백엔드** → `AgentProtocol` 어댑터를 `core/`에 신설
- **새 도메인 라우팅** → `commander/router.py`의 `classify`만 수정
- **UI 변경** → `frontend/src/` 내. Phase 1~4가 frontend를 건드리지 않음
- **버그 픽스** → 영향 받는 단일 모듈만. 분해된 commander 구조 덕에 SPOF는 사라짐

---

## 11. 자주 마주칠 트러블슈팅 (v2 신규)

| 증상 | 원인·해결 |
|---|---|
| `parse_cache_hit`가 절대 안 뜸 | parser_cache.py의 `_global_cache`가 import 시 None이라도 정상. 첫 호출은 항상 miss. 같은 mission 텍스트 + 같은 model로 30분 안에 재호출해야 hit. |
| 같은 캐시 인스턴스인지 의심 | `parse_cache_miss`/`parse_cache_hit` 로그의 `cache_id` 필드 비교. id가 같으면 싱글톤 정상. |
| 5번째 동시 미션이 대기만 함 | 정상. semaphore N=4. 환경변수 `MAX_CONCURRENT_MISSIONS=8` 등으로 override 가능. `mission_runner_waiting` 로그 확인. |
| `migration_applied` 로그가 없음 | 정상 — 이미 적용됐고 idempotent. `schema_migrations` 테이블 조회로 확인 가능. |
| trace_id가 `legacy_*` 접두 | Phase 3 이전 row가 backfill된 것. 신규 row는 `tr_<16hex>` 형식이 정상. |
| `bus_handler_failed` 로그 발생 | subscriber 핸들러 안에서 예외 — fan-out 자체는 계속 진행됨. 어느 핸들러인지 `handler` 필드로 확인 후 그 모듈에서 수정. |

---

## 12. 참고 — 작업 시 절대 손대지 말 것 (이번 v2 안정성을 깨는 영역)

- `core/protocols.py`의 `AgentInput`/`AgentOutput`/`AgentProtocol` 시그니처
- `core/bus.py`의 `TOPIC_*` 상수 값 (외부 계약과 직결)
- `core/telemetry.py`의 `_ctx` ContextVar 키 이름
- `migrations/runner.py`의 `schema_migrations` 테이블 스키마
- `commander/parser_cache.py`의 싱글톤 패턴 (deepcopy 양쪽 + module-level 변수)
- `web/mission_runner.py:_wrapped`의 `async with semaphore` 구조
- v1부터 존재하는 DB 컬럼들 (`missions.id`, `missions.mission_text`, `agent_results.mission_id` 등)

위 영역을 깨야만 풀 수 있는 작업이라면 Phase 6+의 별도 메이저 작업으로 분류.

---

> **변경 이력 요약**
>
> - Phase 0 → 분석만 (ARCHITECTURE.md 작성)
> - Phase 1 → 8 신규 / 3 수정 — 동작 변화 0
> - Phase 2 → 4 신규 / 3 수정 — WS 메시지 흐름이 bus 경유로
> - Phase 3 → 1 SQL / 4 코드 수정 — DB 스키마 +4 컬럼, runtime trace 전파
> - Phase 4 → 1 신규 / 4 수정 — 캐싱·동시성·dead code 제거
> - Phase 5 → 버그 4건 수정(§10.1) + 1 SQL(v3) + parent_task_id 정책 + trace 엔드포인트 + frontend timeline
> - 리브랜딩(2026-06-11) → MAESTRO 개명 + 리팩토링: commander의 Phase 1 호환 별칭·`_emit` 브리지 제거(emitter 직접 호출), emitter의 legacy on_event 파라미터 삭제, parser 함수 내 import 호이스트, 미사용 import 일괄 정리(bus/storage/mission_runner/missions), 앱 아이콘 신규 제작(build/make_icon.py)
> - 일별 자산 스냅샷+데이터 탭(2026-06-13) → ① v13 asset_snapshots 테이블(date PK·기말자산/평가/매입/평가손익/매매손익/수익률/예수금/환율, 전부 원화) + storage.upsert_asset_snapshot(ON CONFLICT date upsert)·list_asset_snapshots(기간 WHERE)·latest_snapshot_date ② portfolio.py compute_balance() 단일 경로로 /balance·스냅샷 공유, take_snapshot(현재 balance→오늘 행 upsert, 매매손익=0 — lot 추적 없음) + POST /api/portfolio/snapshot(수동 시드)·GET /snapshots(start/end) ③ scheduler_loop에 일별 00:00 스냅샷 — _snap_done_date 가드+latest_snapshot_date()!=오늘이면 _take_daily_snapshot 1회(00:00 이후 첫 틱, 실패 시 가드 해제 재시도). 기동 직후 첫 데이터 자동 기록됨(asset_snapshot_saved 2026-06-13) ④ 자산 탭: 총매입금액을 balance.purchase_amount(원화 환산, 소수점 제거 fmtKRW)로, 예수금 카드는 합산(cash_deposit) 크게+₩/$ 분해 작게+클릭 인라인 입력 ⑤ 신규 데이터 서브탭(📈) — DataView: 기간 DateBox 2개(기본 최근 1개월)+1M/3M/6M/1Y 프리셋+📸 지금 스냅샷, 상단 라인 그래프(DevExtreme Chart spline 기말자산 추이, 테마별 축/격자색, ValueAxis 만 단위, key={theme}), 하단 테이블(날짜/기말자산/총손익±=평가+매매/수익률/평가손익/매매손익, 원화·최신순). 검증: snapshots API 1건 실조회·ruff 클린·빌드 통과
> - 증권 탭 대개편(2026-06-13) → ① 나브 "주식 현황"→"증권", 내부 서브탭 대시보드/자산 분리(대시보드=장상태+지수+심리, 자산=요약+보유+차트) ② 장 상태 바(MarketSessionBar) — KST 시각 기준 국내장(프리장NXT/정규장/애프터NXT)·미국장(데이/프리/정규/애프터마켓, 자정넘김 처리) 현재 세션 판정 + ? 호버 시간표 툴팁 ③ 지수 그룹 확장: 글로벌(니케이225·항셍·인도SENSEX·DAX·FTSE·유로스톡스50), 금리/채권(미국10년물 ^TNX·13주 ^IRX·국고채3/10년 ETF 프록시 114260/148070.KS) ④ 시장심리 — GET /api/portfolio/sentiment(CNN Fear&Greed dataviz API, 10분 캐시, 한국어 라벨) + 반원 SVG 게이지(5구간 색·바늘·어제/1주/1개월). 검증: 6그룹 실조회·F&G 33.3(공포)·빌드
> - 주식현황 세션 잠금(2026-06-13) → 기존엔 탭 이탈(언마운트)마다 재잠금이었으나, sessionStorage(maestro_portfolio_unlocked)로 변경: 한 번 비밀번호 해제하면 창이 열려 있는 동안(탭 세션) 탭을 오가도 open 유지, LOCK 버튼 또는 창/프로그램 종료(세션 종료)로만 재잠금. Edge 앱창은 닫으면 세션 소멸→재실행 시 기본 잠금. Portfolio 초기 stage를 sessionStorage에서 복원, verify 성공 시 set·onLock 시 remove
> - 자산탭 마감 보정(2026-06-13) → ① fmtPrice 미국장 매입가/현재가 소수점 4자리(min2/max4) ② 예수금 시드 원화 100,000 + 달러 100,000(POST /deposit) ③ 포트폴리오 차트(종목/국장미장/섹터 비중)는 보유종목 eval_amount_krw만 사용 → 예수금 자동 제외(요약 카드 총자산만 예수금 포함) ④ 다크/라이트: 본문은 var(--txt/--txt-muted) 변수라 자동, DevExtreme 도넛은 key={theme} 리마운트로 범례·라벨 색 확실 갱신. 빌드 통과
> - 예수금 원화/달러 분리+여백(2026-06-13) → ① 예수금을 원화(portfolio_cash_krw)+달러(portfolio_cash_usd) 2키로 분리, GET/POST /api/portfolio/deposit이 amount_krw/amount_usd 둘 다 처리, balance가 cash_krw·cash_usd·cash_deposit(원화환산 합=krw+usd×환율)·total_asset 반환 ② 예수금 카드 ₩/$ 2행 입력 UI ③ 포트폴리오 분석 하단 paddingBottom 64로 여백. 검증: 원화100만+달러500→예수금합 175.8만(환율 1517) 정상·빌드
> - UI 정리+브리핑 고도화(2026-06-13) → ① 주식현황 "종목별 평가손익 막대"(byPnl+ChartCard) 제거 ② 대시보드 관심종목(QuoteWatch)·빠른실행(QuickActions) 위젯 제거(컴포넌트 정의는 보존) ③ 오늘의 브리핑 고도화 — 키워드별 최신순 3건(기존 2건), 각 기사에 출처·발행일(newsDateFmt: published_ts 우선/문자열 폴백, 오늘·어제·M/D HH:MM), 키워드별 마지막 수집 시각, 헤더에 키워드/총건수 + ↻새로고침(활성 키워드 fetchNewsNow 일괄). 검증: 빌드 통과
> - 에이전트 탭 계층 구조도(2026-06-13) → AgentSchema에 is_orchestrator·role(router/orchestrator/worker) 추가, /api/agents 반환. Agents 페이지에 뷰 전환(🗂 팀 구조도 / ▦ 전체 목록): 구조도는 mission_router(진입) → 4개 카테고리 카드(대표 항상 표시) → 클릭 시 워커 펼침(애니메이션), 칩/노드 클릭 시 상세 팝업(도메인·모델·역할·도구·턴, 워커는 직접 실행 버튼). 카테고리별 실행중 카운트·러닝 표시. 검증: role 분포 router1/orch4/worker23, 빌드 통과
> - 에이전트 v3 재설계: 28종+mission_router(2026-06-13) → MAESTRO_REDESIGN_v3 반영. ① registry 22→28종: 신규 mission_router(분류 전담 haiku)·domain_expert(전 분야 적응형 전문가)·decision_planner(비교/결정/계획)·data_analyst(파일 EDA)·equity_analyst(기업 펀더멘털)·technical_analyst(차트), 기존 22종 페르소나 전부 v3 완성본으로 교체 ② 라우팅 교체: 규칙 classify는 fast-path(≤60자 정보질의)만, 그 외는 parser가 mission_router 에이전트 spawn→route JSON(standard=워커 직접배정/complex=오케스트레이터 위임)→TaskGraph, 파싱 실패 시 general_orch 폴백. parser._SYSTEM(구 commander 프롬프트) 제거 ③ claude.py MODEL_MAP 6종 추가(router=haiku, 신규 워커=sonnet) + 전역 프리앰블 v2.1(NON-INTERACTIVE·DATE·FILES FROM PRIOR·OUTPUT CONTRACT) ④ context_routes.json §7.2.3 교체(신규 5종 추가, data_analyst→reporter 죽은 라우트 제거, equity_analyst→strategy 추가) ⑤ frontend AgentVillage AGENT_META 28종·@힌트 23종. 검증: 28종·MODEL_MAP/routes 정합, mission_router 실분류(지식질문→domain_expert standard, 복합코딩→dev_orch complex), verify_commander(route 계약)·v6(28종)·v5·telegram ALL PASS, ruff 클린, 빌드 통과
> - 주식현황 보강(2026-06-13) → ① 도넛 툴팁 NaN 수정 — valueText 파싱 대신 arg.value/arg.percent 사용(원+퍼센트 표기), Label도 percent 기반 ② 차트 라이트/다크 대응 — ThemeContext 소비해 Legend/Label Font color를 테마색(라이트 #0f172a/다크 #e2e8f0)으로 동적 지정(다크 dx테마 고정이라 라이트서 범례 안보이던 문제 해결) ③ 예수금 수동 입력 — app_settings portfolio_cash_krw + GET/POST /api/portfolio/deposit, balance에 cash_deposit(수동 우선, 미입력 시 KIS)·total_asset(평가+예수금), 요약 카드에 예수금(✏️ 인라인 입력)·총자산 추가 ④ 시장지수 원자재 그룹(금 GC=F/은 SI=F/구리 HG=F/WTI CL=F/리튬 LIT)+암호화폐(BTC·ETH) 추가, 섹터 탭 전환(국내/해외/원자재/암호화폐). 검증: 지수 4그룹 실조회(금 4232·은 67)·예수금 우선순위·빌드
> - 주식현황 재구성(2026-06-13) → ① 시장 지수 패널 — GET /api/portfolio/indices(yfinance ^KS11/^KQ11/USDKRW=X/^IXIC/^GSPC/^DJI/NQ=F/^SOX/^VIX/BTC-USD), 국내/해외 그룹 카드(가격·등락액·% 한국식 색) ② 거래내역 섹션·TradesList·Trade·fetchTrades 제거 ③ 보유종목 국내장🇰🇷/미국장🇺🇸 구분 렌더 ④ 포트폴리오 차트(PortfolioCharts) — 종목/국장·미장/섹터 비중 도넛(DevExtreme PieChart) + 종목별 평가손익 발산 막대, 전부 원화 환산(eval_amount_krw) 기준 ⑤ quotes에 sector/quote_type, holdings enrich에 eval_amount_krw·sector. 검증: 지수 10종 실조회(코스피 8123)·holdings sector=ETF·usd_krw=1517 정상
> - 보유종목 편집+미장 실시간(2026-06-13) → 두 이슈 해결: ① 미장 미반영 — holdings가 KIS 빈계좌라 DB 시드(고정 현재가)를 보여주던 것 → portfolio.py _enrich_with_live가 보유종목 현재가를 yfinance 실시간으로 덮어쓰고 손익 재계산(KR=원/US=USD 현지통화), balance는 USDKRW=X 환율로 원화 환산 집계 ② 수량·평단가·종목 편집 — storage list/add/update/delete_holding + POST/PATCH/DELETE /api/portfolio/holdings, PortfolioTab에 ＋종목추가 폼·행별 ✏️수정(수량/평단 인라인)·🗑삭제. 시드의 US 평단이 원화로 잘못 들어가 손익률 -99%였던 것은 편집으로 정정(SOXL 평단 35USD→손익 +586% 정상 확인). 검증: 실시간 보강 live=True·PATCH 재계산·빌드
> - 관심종목 상세화+순서변경(2026-06-13) → core/quotes.py: yfinance .info 활용해 시세 보강 — 종목명·티커(접미사 제거)·market(KR/US)·market_state/라벨(정규장/프리장/애프터장/장마감)·현재 세션 가격(프리/애프터 반영)·등락액(change)+%·정규장 가격(regular_price). v12 ticker_watches.sort_order + reorder_ticker_watches + POST /api/quotes/watches/reorder, 신규 항목은 맨 뒤. 대시보드 QuoteWatch 위젯 재작성: 종목명/티커/시장/세션라벨 2줄 + 가격·등락액·%(한국식 상승빨강/하락파랑) + 프리·애프터 시 정규가 표시, ▲▼ 순서변경(낙관적 업데이트→reorder 저장), 티커로 조회·추가. 검증: 삼성전자/AAPL 실조회(시장라벨·등락액 정상)·reorder 200·v12 적용
> - 힌트/복구 제거(2026-06-13) → 사용자 요청으로 비밀번호 힌트·복구 기능 전체 롤백: admin.py에서 가역 암호화(encrypt/decrypt_password·keystream)·hint/recover 엔드포인트·관련 상수 삭제(검증용 PBKDF2 해시만 유지), client.ts의 adminGetHint/adminRecover/adminSetHint 제거, Portfolio 잠금화면 "힌트" 링크·복구 UI 제거, Admin 힌트 변경 섹션 제거. DB app_settings에서 portfolio_pass_enc·hint_q·hint_a_hash 행 삭제(portfolio_pass_hash만 잔존). 검증: verify 200·/admin/hint 404·/admin/recover 405
> - 비밀번호 힌트/복구(2026-06-12) → admin.py: 힌트 질문(평문)+정답 PBKDF2 해시 저장(초기 "배에 사는 동물?"/"멧돼지"), 비밀번호를 가역 암호화(_PASS_ENC, HMAC-CTR 키스트림·앱 고정 비밀 파생, stdlib만)로도 저장해 복구 시 평문 노출 가능. GET /admin/hint(질문)·POST /admin/recover(정답 맞으면 평문 반환, 실패 0.6s 지연·공백 정규화)·POST /admin/hint(현재 비번 검증 후 Q/A 변경). 비번 변경은 _set_credentials로 해시+암호문 동시 갱신(과거 해시만 갱신하던 분기가 복구문과 어긋난 버그 발견 → 0000 동기 리셋). 잠금화면 "힌트" 링크→질문+정답→비번 표시+자동입력, ADMIN에 힌트 변경 섹션. 보안 트레이드오프 명시: 가역 저장은 평문 노출 기능의 필연(개인 localhost·어깨너머 위협모델). 검증: 복구 암호 라운드트립·정규화·verify/recover/hint/change 동기 유지
> - 주식 현황 스텔스 잠금+ADMIN(2026-06-12) → ① v11 app_settings + routes/admin.py — 비밀번호는 PBKDF2-HMAC-SHA256(iter 240k, random salt) 해시로만 DB 저장, 초기값 0000 시드(ensure_default), POST /api/admin/verify(실패 시 0.6s 지연)·/change-password(403 검증) ② Portfolio.tsx 스텔스: 기본 가짜 404(흰 배경, page-title 미표시) → 1.2초 내 3연속 클릭 → 비밀번호 프롬프트 → 검증 시 실화면, 라우트 이탈 시 자동 재잠금 ③ PortfolioTab 상단 바 — 마지막 새로고침 HH:MM:SS + 🔒 LOCK(누르면 404 복귀), onLock prop ④ ADMIN 탭(/admin) — 비밀번호 입장 후 변경 폼(검증에 쓴 비번을 current로 재사용). 검증: 해시 단위 5케이스·verify true/false·change 200/403·DB값 pbkdf2 프리픽스·404 위장 캡처
> - 주식 현황 크래시 수정(2026-06-12) → 캡처 재현으로 진단: PortfolioTab이 holdings/trades를 배열로 기대했으나 API는 {items:[...]} 봉투 → holdings.reduce에서 런타임 크래시(ErrorBoundary). unwrapItems 헬퍼(배열/봉투 양쪽 방어)로 수정. 추가: balance가 live(예수금만, 평가 0)일 때 요약 카드 0원 vs 테이블 3.5억 불일치 → eval 0이면 스냅샷 집계로 보강하되 live 예수금 유지(source: snapshot+live). 검증: /portfolio 직행 창 캡처 — 요약 4카드(+2.76%)·보유 6종목·오류 배너 없음 확인
> - 탭 미표시 최종 원인(2026-06-12) → 화면 캡처로 실증 진단: 전용 프로필 생성 시점에 받은 index.html이 휴리스틱 디스크 캐시로 고착(당시 서버가 Cache-Control 미전송) — 창을 새로 열어도 재검증 없이 옛 index→옛 JS 로드라 주식 현황 탭 부재. 프로필 캐시(Cache/Code Cache/Service Worker) 삭제 후 재실행으로 해결, 캡처 재확인으로 탭 표시 검증. 이후는 no-cache 헤더가 적용된 응답이 캐시되므로 재발 없음. 부수: 작업표시줄의 깨진 [AgentTower] 고정(구 electron 경로)을 maestro_web 런처로 타깃 교체
> - SPA 서빙 정비(2026-06-12) → 켜져 있던 창에 새 탭이 안 보이던 문제: 서버는 최신 번들 서빙 중이었고 떠 있는 창이 옛 번들을 로드한 상태 → 전용 프로필 창 자동 재시작으로 해결. 재발 방지 2건: ① SPA 라우트 응답에 Cache-Control: no-cache 미들웨어(에셋은 해시 파일명이라 장기 캐시 무해 — 이후 새로고침만으로 새 빌드 반영) ② StaticFiles(html=True)가 /portfolio 직접 진입·F5에서 404 내던 버그 → /assets 마운트 + catch-all SPA fallback(api/ 제외, 경로 탈출 방지, 파일이면 그대로). 스모크: /portfolio 200·/api 404 유지·no-cache 헤더·에셋 200
> - 주식 현황 탭 완성+KIS 연동(2026-06-12) → 병행 작업분(routes/portfolio.py·core/kis_client.py·v10 holdings_snapshot/trades+실보유 시드·Portfolio.tsx/PortfolioTab·/portfolio 네비) 위에: ① quant_trading\.env에서 KIS 자격증명 5종 복사(값 비노출, 실전계좌 IS_VIRTUAL=false) ② kis_client 해외잔고가 NASD만 조회해 NYSE/AMEX 상장 ETF(SOXL 등) 누락되던 버그 → 3거래소 순회 합산+rt_cd 경고 ③ 진단 결과 해당 한투 계좌는 예수금 94,739원/보유 0종목 — API 연동은 정상 동작 확인(타계좌 보유분은 스냅샷으로 표시, KIS_ACCOUNT_NO 교체 시 live 전환) ④ bot.py _uploads_dir cwd 독립화(_PROJECT_ROOT 기준 — 업로드 파일이 Desktop에 떨어지던 문제)+잔재 이동 ⑤ 텔레그램 점검: 폴링 정상(pending 0)·발신 테스트 성공 — 장애는 병행 재기동 타이밍 일시 현상으로 판정
> - 텔레그램 이미지 미션(2026-06-12) → 봇이 사진/이미지 문서(filters.PHOTO|Document.IMAGE)를 수신: workspace/telegram_uploads/에 저장(48h 자동 정리) → 미션 텍스트에 [첨부 이미지+Read 도구 확인 지시] 블록 부착 — claude 에이전트 Read가 이미지를 직접 보므로 별도 비전 API 불필요. 캡션 있으면 즉시 실행, 없으면 30분 대기(pending_images, 여러 장 누적)했다가 다음 텍스트 명령에 합류. handle_mission 본문을 _run_mission(mission, images)으로 공통화 — 진행 표시는 캡션+🖼×N, 대화 맥락엔 "(이미지 N장 첨부)" 저장. 이미지 블록은 === 현재 요청 === 마커 안쪽이라 라우터/파서 분류 영향 없음(테스트 확인). /start 도움말 갱신
> - 입력창 결과 전문 표시(2026-06-12) → 완료 배너가 mission_done.summary(단일 결과 600자 truncate)를 그대로 보여 '…'로 잘리던 문제: ① mission_done 시 탭의 missionDbIds 마지막 값으로 GET /api/missions/{db_id} 조회 → composeFinalText(텔레그램과 동일 정책: 단일=본문 전체/멀티=요약+최종 산출물/실패=마지막 본문, 상한 6만자)로 배너 교체(중복 fetch 가드) ② 배너는 maxHeight 60vh 내부 스크롤 — 결과 전체 열람 가능
> - Edge 앱 창 안정화(2026-06-12) → 창이 저절로 닫히던 문제: 기본 프로필 --app 창은 일반 Edge 브라우징과 같은 프로세스 트리라 일반 창 전체 닫기/Edge 업데이트 재시작에 함께 종료됨(+RAM 89% 압박 시 정리 대상). 해결: maestro_web/launch.ps1을 전용 --user-data-dir(maestro_web/profile)로 전환 — 수명 완전 분리, 중복 실행 방지(기존 창 감지 시 종료), --no-first-run/--disable-background-mode. 검증: 독립 인스턴스 기동 + 재실행 시 증가 0
> - Electron 제거(2026-06-12) → 전환 검증(태스크 Ready·헬스 정상·UI 창 종료 후 백엔드 생존·회귀 4종 ALL PASS) 후 삭제: electron/ 폴더(556MB — 소스 4파일은 electron_backup.zip 123KB 보존), build/build.ps1·maestro.spec(electron 패키징 전용), 구 "MAESTRO" 바로가기(바탕화면/시작메뉴 — "MAESTRO Web"만 유지). run.ps1은 maestro_web/launch.ps1 위임으로 재작성. 디스크 +0.5GB. %APPDATA%\maestro(과거 Electron 실행 데이터)는 사용자 데이터라 보존
> - 웹 버전 maestro_web(2026-06-12) → Electron 무수정 보존 + 별도 프로젝트 `Desktop\code\maestro_web`(코드 복제 없음 — 같은 백엔드:8000·같은 frontend/dist 사용): launch.ps1(백엔드 멱등 보장→Edge `--app=` 독립 창, 기본 프로필 공유로 RAM 절약, Edge 없으면 기본 브라우저 폴백) + launch.vbs + make_shortcuts.ps1("MAESTRO Web" 바탕화면/시작메뉴) + 아이콘. Electron IPC 유일 기능(폴더 열기)은 신규 POST /api/system/open-path(127.0.0.1 전용, explorer /select)로 대체 — MissionControl copyPath가 electronAPI→API→클립보드 3단 폴백. 검증: open-path 스모크 OK, Edge 앱 창 실행 확인(PID 감지)
> - 대시보드 대개편 8종(2026-06-12) → 승인 4종+신규 4종: ① 상태 스트립 — GET /api/stats/health(uptime·is_polling()·scheduler_alive()·큐·디스크 shutil/RAM ctypes GlobalMemoryStatusEx, psutil 불필요), 디스크<8GB 경고/<4GB 위험, 백엔드 무응답 시 빨강 배너 ② 사용량 타일 6종 — 세션/주간 미니 게이지(리셋 카운트다운)+오늘/7일 비용+성공률+미션 수 ③ 관심종목 시세 — v9 ticker_watches + core/quotes.py(yfinance fast_info, KR 6자리→.KS/.KQ 폴백, 10분 캐시) + /api/quotes CRUD(등록 시 시세 검증), 한국식 등락색(상승빨강/하락파랑) ④ 빠른 실행 — localStorage 프리셋 칩+최근 100건 빈도>=2 자동 추천, prefill 네비 재사용 ⑤ 인사이트 — StatsSchema.agent_stats(storage.agent_stats_since 7일 GROUP BY) → 도메인 스택바+비용 TOP5 ⑥ 브리핑 위젯 — 뉴스 헤드라인(워치별 2건)+다음 일정 3건 카운트다운 ⑦ 최근 미션에 SourceBadge(공용 컴포넌트로 추출)+재실행 버튼 ⑧ 위젯은 components/dashboard/Widgets.tsx, 각자 폴링 소유. 스모크: health/agent_stats/quotes(삼성전자 -1.16% 실시세) 전부 동작
> - 뉴스 48시간 필터(2026-06-11) → core/news.py: ① 검색 쿼리에 Google News 기간 연산자 `when:2d`(서버 측 필터) ② 응답 pubDate(RFC822) 파싱 후 48시간 컷 이중 적용(MAX_AGE_HOURS, 파싱 불가/오래된 기사 제외 + skipped_old 로그) ③ RSS가 관련도순이라 그대로 자르면 옛 기사가 섞임 → published_ts 최신순 정렬 후 limit. items에 published_ts 추가(NewsItem 타입 동기). 실검증: 삼성전자 10건·미국 금리 5건 전부 0.4~3.1h 이내
> - 사용량 429 내성(2026-06-11) → claude_usage: ① 429 시 Retry-After 존중 쿨다운(최소 3분) — 쿨다운 동안 업스트림 호출 금지 ② stale-while-error: 모든 실패(429/5xx/네트워크)에서 마지막 성공값 유지(stale=true+stale_reason) — UI 수치가 '조회 실패'로 사라지지 않음 ③ TTL 60→90s ④ Usage 페이지에 '⏳ HH:MM 기준 값 표시 중' 호박색 배너. 단위 테스트(쿨다운 중 stale 반환/성공값 없으면 실패 강등) 통과
> - 히스토리 전문+실시간 연동(2026-06-11) → ① 히스토리 팝업의 에이전트 결과가 렌더에서 500자 slice로 잘리던 것 → 전문 표시(2,000자 초과 시 접기 + '전체 보기 (N자)' 토글, 자수 표시) ② core/activity.py 글로벌 활성 에이전트 레지스트리 — executor.run을 started/finished로 감싸 입력 경로(웹/텔레그램/예약/단발) 무관 추적, 신규 GET /api/stats/active ③ App.tsx 10초 폴링으로 외부발 활성 에이전트를 WS 로컬 상태와 합집합 → 오피스·헤더 상태바가 텔레그램 미션에도 실시간 반응 ④ 히스토리 탭: ↻ 새로고침 버튼 + 마지막 동기화 시각 + 60초 자동 갱신
> - 포탈 3D화+UI 프리미엄(2026-06-11) → ① 포탈 다층 3D: 바닥 발광 플랫폼(원근 타원+동심 링+퍼지는 ripple), 뒤쪽 어두운 출구 링(터널 깊이감), 소용돌이 코어 2겹 역방향 회전, 베벨 프레임(그라데이션+하이라이트 스트로크), 상/하 보석 램프, 부유 파티클 4개 — active 시 회전 가속+이중 글로우 ② styles.css 끝에 '프리미엄 폴리시 레이어'(기존 룰 덮어쓰기 방식): Pretendard/tnum 타이포, 페이지 앰비언트 글로우 배경, 카드 글래스(그라데이션 표면+inset 하이라이트+hover 부상/링), 헤더 blur 글래스, 네비 선택 항목 그라데이션+좌측 액센트 바, 페이지 타이틀 그라데이션 언더바, 버튼 active scale, focus-visible 링, ::selection, 커스텀 스크롤바, domain-tab 그라데이션, stat-card 상단 액센트 라인 — 라이트 모드 전용 보정 포함
> - 오피스 포탈 통로(2026-06-11) → 캐릭터가 존 경계를 아무 데서나 가로지르던 것을 포탈 게이트 경유로: ① 두 존 사이 벽(상/하 세그먼트) + 중앙 포탈 게이트 SVG(이중 링·코어 글로우·대시 회전·램프 펄스) ② CharState.route 웨이포인트 — setCourse()가 존을 건너는 이동에 [포탈 앞→포탈 뒤→목표] 경로를 깔고 rAF가 순차 소비 ③ 통과 연출 — 근접(0.05) 시 캐릭터 opacity 0.45+blur+채도(transform은 rAF 전용이라 충돌 없음), 포탈은 active 글로우 증폭+회전 가속. 같은 존 내 이동·배회는 직행 유지
> - 텔레그램 통신 최적화(2026-06-11) → ① 결과 대기 1h→2h (봇 MISSION_MAX_WAIT_SEC·스케줄러 _WS_TIMEOUT_SEC 7200) ② PTB 기본 커넥션 풀 1개가 송신(edit·청크)과 수신(getUpdates)을 직렬화하던 병목 → 송신용 HTTPXRequest 풀 8 + getUpdates 전용 요청 객체 분리 ③ concurrent_updates(True) — 장시간 미션 중에도 다음 메시지 즉시 처리(기존엔 순차 처리라 무응답처럼 보임) ④ long-poll timeout 50s(재연결 빈도↓) ⑤ 진행 표시 edit 간격 2.0s→1.5s
> - 텔레그램 결과 전문 전송(2026-06-11) → 결과가 잘려 보이던 2중 원인 해결: ① 4096자 제한 — split_message(단락>줄>공백 경계, 코드블록 보존, [n/total] prefix) + send_telegram_chunks 분할 전송(봇 결과·send_notification·예약·뉴스 모두) ② 소스 자체가 짧음 — mission_done.summary는 웹용 요약(단일 결과 600자 truncate)이라, 봇·스케줄러가 완료 후 GET /api/missions/{db_id} 상세에서 결과 전문을 _compose_final_text로 구성(단일=본문 전체, 멀티=요약+최종 산출물, 실패=마지막 실패 본문, 상한 24,000자+리포트 안내). 검증: 구성 4케이스+분할 무손실+verify_telegram ALL PASS
> - 파싱 속도·할당 정확화(2026-06-11) → 'Analyzing mission' 지연 3원인 제거: ① 요약 단계 — 결과 1개면 LLM 호출 생략(본문 truncate, spawn ~8s 절감), 멀티는 haiku로 강등 ② router가 주입된 프로젝트 메모리/탭 맥락까지 분류해 단순 질문이 fast path를 못 타던 버그 → `extract_request()`(=== 현재 요청 === 마커) 기준 분류 + 파서 캐시 키도 동일 적용 ③ 사용자 model_override(fable 등)가 파서까지 적용되던 것 → 파서는 항상 route.model, 오버라이드는 실행 에이전트에만. 추가: 정보성 질의 패턴(_QUERY_PAT) fast 확대(단 도메인 키워드 있으면 양보 — 전문 에이전트 할당 우선), invest/wealth는 파이프라인 신호(_PIPELINE_KW)나 80자 초과일 때만 opus(complex), 그 외 sonnet(standard). fast path가 모델 선택과 무관하게 동작. 검증: 라우터 단위 11케이스 + verify_commander/v6 ALL PASS + 실측(fast 질의 25s, 파서·요약 0회)
> - 장애 복구: venv 소실(2026-06-11 03시) → 새벽 02:40 디스크 정리(추정)가 `%LOCALAPPDATA%\pypoetry\Cache\virtualenvs`의 site-packages를 대량 삭제(claude_agent_sdk 포함). 백엔드는 메모리 로드된 모듈로 연명해 API는 200이지만 에이전트 실행(CLI spawn)은 전부 'Control request timeout: initialize'/'WinError 5'로 실패 → UI·텔레그램 모두 무응답 증상. 복구: venv 재생성 + **프로젝트 내부 `.venv`로 이전**(poetry.toml `virtualenvs.in-project=true` — "Cache" 경로가 정리 도구에 휩쓸리는 것 원천 차단, poetry lock도 ruff 추가분 반영해 재생성). 부차 발견: 워치독과 수동 기동이 겹치면 패자 인스턴스의 텔레그램 폴링이 Conflict 로그를 남김(단일 기동으로 해소 — 수동 재기동 시 kill 후 즉시 기동할 것). 검증: 미션 #50/#51 성공($0.03~0.07 정상 과금)
> - 백그라운드 서비스화(2026-06-11) → Windows 작업 스케줄러 태스크 "MAESTRO Background Service" 등록(관리자 권한 불필요, 현재 사용자): ① 로그온 시 백엔드(뉴스 브리핑·텔레그램 봇·예약 스케줄러 포함) 자동 기동 ② 5분 워치독 — 죽으면 재기동(멱등 런처 build/start_backend_service.ps1: 포트 살아있으면 즉시 종료) ③ VBS 래퍼(run_hidden.vbs)로 콘솔 플래시 없이 완전 숨김 ④ ExecutionTimeLimit=0 필수(Task Scheduler가 자식을 잡 오브젝트로 추적해 제한 시 백엔드까지 kill — 주석 명시). 설치/제거: build/install_service.ps1 [-Uninstall]. 검증: kill→태스크→복구, 멱등성(중복 기동 0)
> - 뉴스 마무리(2026-06-11) → ① v8 `news_watches.limit_count`(1~10) — 키워드별 TOP 기사 수 선택·편집(등록/편집 셀렉트 + 일정 배지 표시, 수집·발송 모두 반영) ② 글리프가 깨져 보이던 버튼들을 텍스트로 교체(🗑→삭제, ⏸/▶→일시정지/재개, ✏️→수정/편집, 🗓 제거) ③ 시간 입력 150px (오전/오후 표기 잘림 해결)
> - 뉴스 일정·봇 분리(2026-06-11) → ① v7 `news_watches.days`(JSON [0..6] 월=0, 빈=매일) + `compute_next_news_run`(요일 인식 다음 실행 계산) ② 뉴스 일정 UI 고급화 — 매일/평일/주말/요일 다중 선택 필 칩(DayPicker) + 일정 미리보기 + 카드의 🗓 일정 배지 클릭 편집 ③ 뉴스 발송을 전용 봇(@thismine_newsroom_bot, TELEGRAM_NEWS_BOT_TOKEN)으로 분리 — 소통용 봇(@thismine_claude_bot)과 채널 구분, `send_notification(token=, parse_mode=)` 확장 ④ 브리핑 메시지 HTML화: 긴 URL 대신 제목 · <a>LINK</a> 하이퍼링크 + 미리보기 비활성
> - 정리+알림 고급화(2026-06-11) → ① 히스토리 팝업: DevExtreme ScrollView가 Popup 내부에서 높이 계산이 어긋나 하단이 잘리던 문제 → 일반 스크롤 div로 교체 ② 전체 코드 점검(ruff F401/F811/F841): 미사용 import 14건·미사용 변수 3건·dead code(_MAX_RISK_RETRIES, MissionStartResult, electron session destructure) 제거 — All checks passed ③ 완료 알림 고급화: 알림 아이콘+클릭 시 창 포커스+tag로 스팸 방지+비용 표시, WebAudio 완료 차임(성공 3음 상승/실패 2음 하강, 외부 에셋 없음)
> - 뉴스 UX+오피스 고급화(2026-06-11) → ① 뉴스/예약 카드의 날짜 줄이 txt-dim(다크에서 배경과 동색)으로 안 보이던 문제 → txt-muted로 ② 네이티브 입력(time picker 등) color-scheme를 테마와 일치 ③ 키워드/시간 텍스트 클릭만으로 바로 편집 진입(✏️ 힌트) + 뉴스 항목에 발행일 표시 ④ AgentVillage 고급화 — 작업존 타일 바닥, 라운지 카펫 톤+SVG 가구(소파·커피테이블·화분·창문 2개), 존 라벨 필 배지, 작업 중 책상 모니터 점등+글로우(코드 라인·머그컵), 조명 비네트
> - 안정화+자율모드(2026-06-11) → ① AgentVillage 위치 상태를 모듈 레벨 영속화 — 라우트 전환 리마운트에도 작업 중 캐릭터는 책상 유지, 첫 동기화는 걷기 재생 없이 즉시 배치(다른 탭에 있는 동안의 출근/퇴근은 텔레포트), 전역 runningAgents(헤더 상태바와 동일 소스) 연동 ② 히스토리 팝업 90%/90%(max 1280) 확대 ③ claude.py CLI spawn 실패(WinError 5/액세스 거부) 자동 재시도 3회(출력 시작 전에만) ④ 공통 프리앰블에 웹 조사 직행(WebSearch/WebFetch 우선, PowerShell·curl 금지)·matplotlib 한글 폰트(Malgun Gothic)+savefig 차트 지침 ⑤ exec_mode 'auto'(완전 자동: bypassPermissions+자율 진행 지시) 추가 — Shift+Tab 순환·마지막 설정 기억에 자동 포함
> - 에이전트 계층 재설계 v6(2026-06-11) → **하이브리드 2계층 위임**: Commander(총괄 판단)가 단순 작업은 실무 직접 오더, 복합 작업은 카테고리 대표(오케스트레이터)에 위임해 대표가 실무 TaskGraph 생성. 카테고리 4종 = 일반/코딩/주식/자산관리. **22종 구성**: 대표 4(general_orch·dev_orch·invest_orch·wealth_orch) + 일반 3(general·researcher·writer) + 코딩 7 + 주식 5 + 자산관리 3(portfolio_manager·budget_planner·tax_advisor). router 4도메인 분류(RouteResult.domain) + parser 프롬프트 계층 재작성 + MODEL_MAP/context_routes 확장. **뉴스 브리핑**: v6 `news_watches` — 키워드별 매일 지정 시각 Google News RSS TOP10(제목+링크) 수집(`core/news.py`, API키 불필요), last_items 저장 + 텔레그램 발송, `/api/news/watches` CRUD·즉시수집·미리보기 + frontend "뉴스 브리핑" 페이지(인라인 편집·토글·삭제). electron 외부 링크는 기본 브라우저로(setWindowOpenHandler). AgentVillage 22종 동적 책상 그리드. 검증: build/verify_v6.py(실수집 포함)
> - UI 다듬기(2026-06-11) → ① 라이트 모드에서 DevExtreme(Popup/DataGrid/List 등) 다크 표면을 `[data-theme="light"]` 오버라이드로 보정 + History 팝업·TraceTimeline의 하드코딩 다크 색상을 전부 테마 변수화 ② Electron 창 크기/위치/최대화 기억 (`window-state.json`, 디스플레이 밖 복원 방지) ③ 밝기 조절 자연화 — 테마별 좁은 범위(다크 ±25%, 라이트 ±12%) + filter 0.25s 전환 ④ 헤더 블러, 사이드바 둥근 필 메뉴(선택 틴트), 미션 탭 필 형태, 라이트 모드 카드 그림자
> - 자동화 확장 v5(2026-06-11) → ① **예약 미션**: `scheduled_missions` 테이블(v5) + `web/scheduler.py` 30초 폴링 루프(lifespan 태스크) + `/api/schedules` CRUD·즉시실행 + frontend "예약 미션" 페이지. 주기 3종(daily/weekly/interval, cron 의존성 없음), 완료 시 텔레그램 알림(`send_notification` — TELEGRAM_NOTIFY_CHAT_ID/허용 사용자 첫번째), source='schedule'(⏰ 배지) ② **프로젝트 메모리**: missions.working_dir(v5) 저장, 같은 폴더 최근 성공 미션 요약 3건을 새 미션에 자동 주입(탭 맥락 있으면 생략) ③ **대기열 가시화**: mission_runner running/waiting 추적 + GET /api/stats/queue + Dashboard 대기열 카드 ④ **Phase 6 OTel export**: `core/otel_export.py` — 의존성 없는 OTLP/HTTP JSON, OTEL_EXPORTER_OTLP_ENDPOINT 설정 시에만 미션 trace 송신(tr_/sp_ → 32/16hex 패딩) ⑤ **결과물 열기**: electron open-path IPC(shell.showItemInFolder) — 로그의 Saved: 경로 클릭 시 탐색기, 비Electron은 클립보드 폴백. 검증: build/verify_v5.py
> - 버그픽스+기능(2026-06-11) → ① removeChild 오류 수정: 라우트 전환 key를 DevExtreme Drawer 직계 자식에서 React 소유 안쪽 래퍼(.route-anim)로 이동 (Drawer가 자식 DOM을 재배치해 React 리마운트와 충돌하던 문제 — 재발 방지 주석 명시) ② 미션 완료/오류 시 데스크톱 알림 (창이 백그라운드일 때만, Notification API) ③ 히스토리 상세 팝업 "🔁 다시 실행" — 미션 텍스트를 명령 입력창에 prefill (location.key 기반 중복 방지)
> - UX 업그레이드(2026-06-11, 멀티에이전트 워크플로) → ① 모델 티어에 Fable 5(`claude-fable-5`, tier 3) 추가 + effort 5단계(balanced/thorough/max/xhigh/ultracode — max는 opus 상한 유지, xhigh는 +1 fable 허용, ultracode는 +2 승격·턴 3배) ② 명령 입력창: Fable 5 옵션·effort 5단계·`mc_last_settings`로 model/effort/execMode/permissionLevel 마지막 설정 영속(새 탭·재시작 기본값) ③ Shift+Tab으로 실행 모드 순환(auto_edit→plan→ask) ④ 비용 현황 계정 한도 1분 리프레시 + "재설정 시각 · 잔여 시간" 표시 ⑤ 라우트 전환/카드 진입/입력 포커스 글로우 등 Motion polish (prefers-reduced-motion 대응). 테마·밝기 영속화는 기존 구현 확인(변경 없음)
> - 텔레그램 통합(2026-06-11) → 기존 독립 시스템(claude-code-telegram, 미사용 전환)을 대체. `telegram/bot.py`: ① 채팅별 대화 맥락 48시간 보관(`{DATA_DIR}/telegram_context.json`, ContextStore) ② 미션에 맥락 자동 주입 후 `POST /api/missions (source=telegram)` ③ 진행 표시(분석→Phase→에이전트 ✓/✗)·완료 요약 리턴은 기존 형식 유지 ④ `TELEGRAM_ALLOWED_USERS` 화이트리스트 ⑤ /reset으로 맥락 초기화. 봇은 maestro-web 프로세스 lifespan에서 백그라운드 폴링(별도 콘솔 없음). v4 마이그레이션 `missions.source`(web/telegram/cli) + History 탭 "입력 경로" 컬럼. run.ps1 백엔드를 숨김 실행으로 전환(로그 logs/backend*.log). 검증: build/verify_telegram.py
> - 대시보드 2D 오피스(2026-06-11) → 3D 씬(react-three-fiber)을 `components/AgentVillage.tsx`로 교체: 에이전트 15종이 치비 사람 캐릭터로 라운지 배회(랜덤 웨이포인트+휴식), 작업 시작 시 자기 책상으로 이동해 타이핑, 종료 시 라운지 복귀. rAF+DOM transform 직접 조작(React state 미사용)으로 60fps. three/@react-three/* 의존성 제거(번들 3.7→2.7MB). 비활성 에이전트는 회색+💤
> - 계정 사용량 연동(2026-06-11) → `core/claude_usage.py` 신설: Claude CLI OAuth 자격증명(`~/.claude/.credentials.json`)으로 `GET api.anthropic.com/api/oauth/usage` 호출(헤더 `Authorization: Bearer` + `anthropic-beta: oauth-2025-04-20`, 60초 캐시) — claude.ai 설정과 동일한 세션(5h)/주간/모델별 한도 %를 `/api/usage` 응답의 `account` 필드로 노출(additive, 기존 키 불변). frontend Usage 페이지 "플랜 사용량 한도" 섹션 + UsageWidget 실세션 % 표시. 토큰은 읽기 전용, 로그·응답에 미노출. 실패 시 `available=false`로 강등(로컬 비용 집계는 항상 동작)
>
> 모든 Phase 동안 외부 8 HTTP + 13 WS 이벤트 + v1 DB 컬럼 0 변경 (Phase 5는 trace 엔드포인트 1개 *추가*).
