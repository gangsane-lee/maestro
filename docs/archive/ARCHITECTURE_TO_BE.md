# MAESTRO — TO-BE 아키텍처 청사진

> 이 문서는 **목표 상태**를 정의합니다. 현재 상태는 [ARCHITECTURE.md](./ARCHITECTURE.md) 참고.
> 마이그레이션은 점진적으로 5개 Phase에 걸쳐 진행 — 각 Phase는 독립적으로 배포·롤백 가능.

---

## 0. 재구성 동기

AS-IS의 다음 약점을 해결:

1. `commander.py` 627줄에 parsing/scheduling/retry/risk/replan/save_report 6책임 혼재 → SRP 위반
2. `_AUTO_CONTEXT_MAP`이 코드 분기로 박혀 새 에이전트 추가 시 commander 수정 필요
3. 에이전트 간 협업이 직접 호출(`circuit_registry.call`) → 메시지 패턴 도입 어려움
4. 동시에 한 미션만 처리 (`asyncio.create_task` 단일) → 멀티 사용자/탭 동시 실행 한계
5. WebSocket emit이 commander 안에 산재 → forwarder 분리·테스트·우회 불가
6. mission_id 외에 trace 단위가 없어 한 미션 안 LLM 호출들의 인과 관계 추적 어려움
7. parser가 매번 LLM 호출 → 같거나 비슷한 mission도 재분해
8. `ClaudeClient`가 단일 어댑터 — 다른 모델/로컬 LLM/평가 모드 추가 불가

## 1. 목표 아키텍처

```
┌──────────────────────────────────────────────────────────────────────┐
│                        외부 계약 (불변)                                │
│  HTTP /api/missions  ·  WS /missions/{id}/ws  ·  missions.db        │
└─────────────────────────────┬────────────────────────────────────────┘
                              │
                ┌─────────────▼──────────────┐
                │  Application Layer (신설)   │
                │  MissionRunner             │
                │  - mission_id, trace_id    │
                │  - semaphore(N=4)          │
                │  - DB draft + storage      │
                └─────┬───────────────┬──────┘
                      │               │
        ┌─────────────▼─────┐   ┌─────▼──────────────┐
        │   Commander       │   │   MessageBus       │
        │   ├ run.py        │◄──┤   in-process       │
        │   ├ dag.py        │   │   publish/subscribe│
        │   ├ scheduler.py  │   │   topics: 13개     │
        │   ├ context_bus.py│   │   = WsEvent 타입   │
        │   ├ risk_gate.py  │   └─────┬──────────────┘
        │   └ save_report.py│         │
        └─────────┬─────────┘         ▼
                  │           ┌────────────────────┐
                  │           │  Subscribers       │
                  ▼           │  - WSForwarder     │
        ┌─────────────────┐   │  - DBPersister     │
        │ AgentProtocol   │   │  - MetricsExporter │
        │ (Protocol)      │   │  - DebugTracer     │
        │   .run(in)→out  │   └────────────────────┘
        │                 │
        │ ClaudeAgent     │           │
        │ FallbackAgent   │           ▼
        │ MockAgent (test)│   ┌────────────────────┐
        └─────────────────┘   │  Telemetry         │
                              │  (structlog +      │
                              │   contextvars      │
                              │   trace_id span)   │
                              └────────────────────┘
```

## 2. 컴포넌트별 책임

### 2.1 MissionRunner (`src/maestro/web/mission_runner.py`, 신설)

- FastAPI 라우터와 Commander 사이 얇은 계층
- 책임:
  - mission_id 발급(UUID v4)
  - trace_id 생성 (mission_id와 별도, 향후 분산 추적 지원 대비)
  - DB draft 삽입
  - **semaphore 제한** — 동시 미션 N개(기본 4, 환경변수 `MAX_CONCURRENT_MISSIONS`)
  - 큐 생성, background task spawn
  - Telemetry context bind
- 외부 계약: `start_mission(req: MissionRequest) -> MissionStartResponse`

### 2.2 Commander 6모듈 (`src/maestro/commander/`)

| 파일 | 책임 |
|---|---|
| `run.py` | `Commander.run()` 진입 — orchestration 흐름 (이전 commander.py의 외형) |
| `dag.py` | TaskGraph 생성/검증/replan/직렬화 |
| `scheduler.py` | phase 실행, `asyncio.gather`, retry, context 전달 |
| `context_bus.py` | 에이전트 결과 캐시 + 다음 에이전트 prompt 보강 (현재 `_AUTO_CONTEXT_MAP` 대체) |
| `risk_gate.py` | invest 도메인 risk_manager REJECTED 처리 |
| `save_report.py` | 미션 완료 시 마크다운 리포트 생성 |
| `__init__.py` | public re-export (`Commander`, `RunResult`) |

`commander.py`(기존 단일 파일)은 backward-compat shim으로 유지: `from .commander import *`만 들어있음.

### 2.3 AgentProtocol (`src/maestro/core/protocols.py`, 신설)

```python
class AgentProtocol(Protocol):
    name: str
    domain: str

    async def run(self, input: AgentInput) -> AgentOutput: ...
```

- 기존 dataclass `Agent`(registry.py)는 metadata, 새 `AgentProtocol`은 behavior
- Adapter: `ClaudeAgent(agent_dataclass, claude_client)`가 protocol 구현
- 테스트용 `MockAgent`, `FallbackAgent`도 같은 protocol 구현

### 2.4 MessageBus (`src/maestro/core/bus.py`, 신설)

```python
class MessageBus(Protocol):
    async def publish(self, topic: str, event: dict) -> None: ...
    def subscribe(self, topic: str, handler: Callable) -> Unsubscribe: ...
```

- 기본 구현: `InProcessMessageBus` (asyncio.Queue 다중 fan-out)
- Topic 상수:
  ```
  TOPIC_PARSING        TOPIC_GRAPH          TOPIC_GRAPH_UPDATED
  TOPIC_PHASE_START    TOPIC_AGENT_START    TOPIC_AGENT_PROGRESS
  TOPIC_AGENT_DONE     TOPIC_RISK_RETRY     TOPIC_REPLANNED
  TOPIC_MISSION_DONE   TOPIC_REPORT_SAVED   TOPIC_ERROR
  TOPIC_CANCELLED
  ```
- Subscriber 등록 예 (Phase 2에서 연결):
  - `WSForwarder` — 모든 13 토픽 → `ws.send_json`
  - `DBPersister` — agent_done → agent_results INSERT
  - `MetricsExporter` (선택) — agent_done → counter/histogram

### 2.5 Telemetry (`src/maestro/core/telemetry.py`, 신설)

```python
@contextmanager
def bind_context(**kwargs) -> Iterator[None]: ...
# 사용:
with bind_context(mission_id=..., trace_id=..., agent="frontend"):
    logger.info("agent_start")   # 자동으로 위 필드 부착
```

- `contextvars.ContextVar` 기반 (async-safe)
- structlog `merge_contextvars` processor와 연결
- 추후 OpenTelemetry export 추가 가능 (Phase 5+)

### 2.6 DB 마이그레이션 (Phase 3에서 적용)

```sql
ALTER TABLE missions      ADD COLUMN trace_id TEXT;
ALTER TABLE agent_results ADD COLUMN trace_id TEXT;
ALTER TABLE agent_results ADD COLUMN span_id TEXT;
ALTER TABLE agent_results ADD COLUMN parent_task_id TEXT;
CREATE INDEX IF NOT EXISTS idx_agent_results_trace ON agent_results(trace_id);
UPDATE missions SET trace_id = 'legacy_' || id WHERE trace_id IS NULL;
UPDATE agent_results SET trace_id = (SELECT 'legacy_' || id FROM missions WHERE id = agent_results.mission_id) WHERE trace_id IS NULL;
```

이 SQL은 `src/maestro/migrations/v2_trace.sql`에 작성 — 러너는 `version` 테이블 보고 idempotent 적용.

## 3. 외부 계약 (불변 — 절대 깨지지 않음)

- HTTP: `POST /api/missions`, `GET /api/missions`, `GET /api/missions/{id}`, `DELETE /api/missions/{id}/cancel`
- HTTP: `GET /api/agents`, `POST /api/agents/{name}/run`
- HTTP: `GET /api/stats`, `GET /api/usage`
- WebSocket: `/api/missions/{mission_id}/ws` + 13개 이벤트 타입
- DB: 기존 컬럼 그대로 (새 컬럼은 추가만)
- 워크스페이스 경로: `%APPDATA%\maestro\{workspace,data}\` 그대로

## 4. 마이그레이션 Phase 계획

| Phase | 산출물 | 회귀 위험 | 완료 신호 |
|---|---|---|---|
| **1 (현재)** | 설계 문서 + commander 분해 + Protocol/Bus/Telemetry **스켈레톤** | 낮음 | 외부 동작 100% 동일 |
| 2 | Bus 활성화 — WSForwarder가 commander의 `on_event`를 대체 + ContextBus 데이터화 | 중 | WS 이벤트 동일하지만 송신 경로가 bus를 거침 |
| 3 | DB 마이그레이션 v2 + trace_id/span_id 전파 | 중 | 새 컬럼 채워짐, 기존 쿼리 정상 |
| 4 | semaphore N=4 활성화 + parser 캐싱 | 중 | 동시 미션 4개 가능, 같은 mission 즉시 응답 |
| 5 | frontend trace timeline 뷰 + 새 시각화 | 낮 | UI 추가, 백엔드 무변경 |

각 Phase 끝: 진단 스크립트 한 번 + 사용자 확인 후 다음 Phase.

## 5. 새 에이전트 추가 절차 (TO-BE)

1. `src/maestro/agents/{dev|invest}/__init__.py`에 system prompt 추가
2. `agents/registry.py`의 `AGENT_REGISTRY`에 메타데이터 등록
3. (필요 시) `context_bus`의 데이터 룰 JSON에 컨텍스트 전달 규칙 추가
4. (필요 시) `frontend/src/features/mission/useMissionDropdown.ts`의 `AGENT_NAMES` 추가

**Commander 코드는 더 이상 수정 필요 없음** (현재는 `_AUTO_CONTEXT_MAP`을 수정해야 함).

## 6. 테스트 전략

- **단위**: 각 commander 모듈 + protocols 모킹 가능
- **통합**: `InProcessMessageBus` + `MockAgent`로 commander 전체 흐름을 LLM 없이 테스트
- **회귀**: 진단 스크립트로 emoji 포함 미션 → `parsing→graph→...→mission_done` 13 이벤트 시퀀스

## 7. 비고

- Bus는 Phase 1에서는 **스켈레톤만** — 아직 commander가 사용하지 않음. Phase 2에서 실제 publisher가 됨.
- Telemetry도 Phase 1에서 인프라만, Phase 2~3에서 commander/scheduler가 적극 사용.
- 이렇게 단계화한 이유: 각 Phase가 import 변경/동작 변경 둘 중 하나만 일으켜 회귀 분석을 쉽게.
