# 에이전트 (`/agents`)

## 목적
MAESTRO의 28종 에이전트 팀 구조를 시각화하고, 개별 에이전트의 비활성화·직접(단발) 실행을 관리하는 화면. 라우터 1 + 오케스트레이터 4 + 워커 23 = 28종.

## 화면 / 주요 기능
- 뷰 전환 2종: `tree`(팀 구조도, 기본) / `grid`(전체 목록).
- 팀 구조도: `mission_router`(분류 진입점) → 4개 카테고리(general/dev/invest/wealth) 대표(오케스트레이터) → 워커. 카테고리 클릭 시 소속 워커 펼침, 칩 클릭 시 상세 팝업.
- 전체 목록: 도메인 필터 탭(ALL/일반/코딩/주식/자산관리) + 카드(설명·도메인·모델·GATE/RUNNING/DISABLED 배지·최대 턴 수). 활성/비활성 토글, "직접 실행" 버튼.
- 직접 실행 팝업: 작업 텍스트 입력 → 단발 실행 → 성공/실패·비용·소요시간·결과 본문 표시.
- RUNNING 배지: 미션 컨트롤에서 실행 중인 에이전트를 전역 상태로 실시간 표시.

## 프런트엔드
- 파일: `frontend/src/pages/Agents.tsx`. 하위 컴포넌트: `AgentTree`, `AgentChip`. DevExtreme `Popup`/`TextArea`/`Button`/`LoadIndicator` 사용.
- 상태/저장:
  - `agents`(목록), `disabled`(비활성 목록), `lockedSet`(비활성 불가), `filter`/`view`/`openDomains`, `selected`(상세), `runTarget`/`task`/`result`/`running`(직접 실행).
  - `ActiveMissionsContext`의 `runningAgents`(Set) 구독.
  - localStorage: `STORAGE_KEYS.disabledAgents` — 단, 백엔드가 source of truth라 마운트 시 `getDisabledAgents()`로 재동기화.
- 역할 분류: `role === 'router'`는 라우터, `is_orchestrator`는 대표, 나머지는 워커. `DOMAIN_ORDER = [general, dev, invest, wealth]`로 그룹핑.

## 호출 API
| 메서드 · 경로 | 용도 |
|---|---|
| GET `/api/agents` | 28종 목록(name·description·model·tool_names·max_turns·critical·domain·role) |
| GET `/api/agents/disabled` | 비활성 목록 + locked 목록 |
| PUT `/api/agents/disabled` | 비활성 목록 전체 교체(LOCKED·미등록 자동 제외) |
| POST `/api/agents/{name}/run` | 단일 에이전트 직접 실행 |
| GET `/api/agents/overrides` | 에이전트별 model·max_turns 오버라이드 + 기본값 |
| PUT `/api/agents/overrides/{name}` | 한 에이전트 model·max_turns 오버라이드(빈값=해제) |

## 백엔드 처리
- 라우터: `src/maestro/web/routes/agents.py` (prefix `/api/agents`).
- `list_agents`: `AGENT_REGISTRY`(`agents/registry.py`)를 순회해 `AgentSchema`로 변환. 모델은 `MODEL_MAP.get(name)`(기본 sonnet), role은 router/orchestrator/worker로 산출.
- `put_disabled`: `agent_disable.set_disabled()`로 정규화(LOCKED·미등록 제외) → DB `app_settings('disabled_agents', JSON)` 영속 → 라우팅 즉시 강제.
- `put_override`: `agent_settings.set_one(name, model, max_turns)` → DB `app_settings('agent_overrides', JSON)` 영속. 개별 에이전트의 모델·턴 수를 역할별 기본값에서 덮어쓴다(빈값이면 해제).
- `run_agent`: `Task(id="direct_1", agent=name)` + 빈 `MissionContext` → `AgentExecutor(_client).run(config, task, context, working_dir)` → `AgentRunResponse`(content·success·cost·duration_ms). Commander/파서를 거치지 않는 단발 실행.
- 레지스트리 구조(`agents/registry.py`):
  - 라우터 1: `mission_router`(domain·complexity 판정 후 위임/직접배정).
  - 오케스트레이터 4: `general_orch` · `dev_orch` · `invest_orch` · `wealth_orch`(각 도메인 TaskGraph 계획만).
  - 워커 23: general(7) general/researcher/writer/data_analyst/domain_expert/decision_planner(+general_orch) · dev(8) backend/frontend/database/devops/tester/code_reviewer/docs_writer(+dev_orch) · invest(8) market_data/strategy/backtester/risk_manager/equity_analyst/technical_analyst/reporter(+invest_orch) · wealth(4) budget_planner/portfolio_manager/tax_advisor(+wealth_orch).
- DB 테이블 / 저장: 별도 테이블 없음 — `app_settings` 키 `disabled_agents`, `agent_overrides`에 JSON 저장(lifespan에서 load).

## 데이터 흐름
1. 마운트 → `listAgents()` + `getDisabledAgents()` 동시 호출, 비활성/locked 동기화.
2. 토글 클릭 → `toggleDisabled` → 낙관적 갱신 후 `setDisabledAgents(next)` → 서버 정규화 결과로 재동기화(locked는 무시).
3. 직접 실행 → `runAgent(name, task)` → POST `/api/agents/{name}/run` → 결과 팝업 표시.

## 주의사항 / 알려진 이슈
- LOCKED(오케스트레이터 5종 = 라우터 포함 `is_orchestrator` + `general` + `risk_manager`)는 비활성화 불가 — 끄면 라우팅·폴백·리스크 게이트가 무너진다. 프런트는 `lockedSet`으로 토글을 차단하고 백엔드도 `_sanitize`로 재차 제외.
- 비활성 목록의 진실은 백엔드 — localStorage는 캐시일 뿐 마운트 시 서버값으로 덮어씀.
- 개별 model/max_turns 오버라이드 API(`/overrides`)는 백엔드에 존재하나 이 페이지(Agents.tsx)에는 UI가 없음 — 오버라이드 편집 UI는 별도(Admin) 탭에서 제공.
- DevExtreme `Popup`은 children 직접 전달 시 미렌더 → `contentRender`로 우회.
- `GET /api/agents`·`POST /api/agents/{name}/run`은 외부 계약(시그니처·응답 schema 불변).
