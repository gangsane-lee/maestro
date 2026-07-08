# 미션 히스토리 (`/history`)

## 목적
과거 실행한 모든 미션을 표로 조회하고, 행을 클릭해 상세(요약·실행 타임라인·에이전트별 결과 전문)를 팝업으로 확인하는 탭. 텔레그램·예약 등 외부 경로로 실행된 미션도 자동 갱신으로 나타난다.

## 화면 / 주요 기능
- **미션 그리드**(DevExtreme DataGrid): 시작 시각(기본 내림차순)·임무·입력 경로 배지·성공/실패·비용(USD). 검색 패널 + 필터 행 + 페이지네이션(기본 20/페이지).
- 상단 **수동 새로고침** 버튼 + 마지막 동기화 시각, 로드 실패 시 에러 배너.
- 행 클릭 → **상세 팝업**(90% × 90%, 드래그/ESC 닫기): 미션 원문, 메타(시작·소요·비용·경로·성공 여부), "🔁 다시 실행"(`/mission`으로 prefill), 요약 박스, **실행 타임라인**(`TraceTimeline`), **에이전트 결과** 목록(2000자 초과 시 접기/펼침).
- `?id=` 쿼리(대시보드에서 진입)로 특정 미션 지정 가능.

## 프런트엔드
- 파일: `frontend/src/pages/History.tsx` (주요 컴포넌트: DevExtreme `DataGrid`/`Popup`, `components/SourceBadge`, `components/TraceTimeline`)
- 상태/저장:
  - 로컬 상태만 사용(Context·localStorage 없음): `missions`, `selected`(상세), `popupVisible`, `loading/refreshing`, `lastSync`, `error`, `expandedResults`(task_id 기준 펼침 Set).
  - `useEsc(popupVisible, …)`로 ESC 닫기.
  - 폴링: 최초 로드 + `setInterval` 60초 자동 갱신(`refresh`).

## 호출 API
| 메서드 · 경로 | 용도 |
|---|---|
| GET `/api/missions?limit=100` | 미션 목록 (`api.listMissions`) |
| GET `/api/missions/{id}` | 미션 상세 — 요약·결과 배열 (`api.getMission`, 행 클릭) |
| GET `/api/missions/{id}/trace` | 실행 타임라인 span (`api.getMissionTrace`, TraceTimeline) |

## 백엔드 처리
- 라우터: `src/maestro/web/routes/missions.py` (prefix `/api/missions`)
- 핵심 함수/로직:
  - `list_missions(limit≤100, offset)` → `storage.recent_missions(limit, offset)` → `MissionSummarySchema[]`.
  - `get_mission(mission_id)` → `storage.get_mission(id)`, 없으면 404, `MissionDetailSchema`(mission, started/ended_at, success, total_cost, summary, source, results[]).
  - `get_mission_trace(mission_id)` (Phase 5) → `storage.get_mission_trace(id)` → `MissionTraceSchema`(trace_id, started_at, ended_at, spans[]). span = {task_id, parent_task_id, span_id, agent, success, cost, duration_ms, started_at}.
  - (참고) POST·WS·DELETE cancel 등 실행 경로는 같은 라우터에 있으나 히스토리 탭은 GET 3종만 사용.
- DB 테이블 / 저장: 읽기 전용. `missions`(요약·비용·trace_id) + `agent_results`(에이전트별 content/cost/duration + trace/span/parent_task_id/started_at). 트레이스 컬럼은 Phase 3~5 마이그레이션으로 추가.

## 데이터 흐름
미션 완료 시 `_run_mission_bg`가 `complete_mission`/`save_mission`으로 `missions`+`agent_results`에 저장 → 히스토리 그리드가 60초 폴링 + 수동 새로고침으로 목록 로드 → 행 클릭 시 `getMission`으로 상세, 결과가 있으면 `TraceTimeline`이 별도로 `getMissionTrace` 호출 → span을 `parent_task_id` 트리로 정렬 후 `started_at`+`duration_ms` 간트 바 렌더(타이밍 미기록 legacy는 상대 길이 폴백).

## 주의사항 / 알려진 이슈
- `limit`은 백엔드에서 최대 100으로 제한 — 그 이상은 페이지 단위 조회 필요(현재 프런트는 100 고정 로드).
- DevExtreme `ScrollView`가 Popup 내부에서 높이 계산이 어긋나 하단이 잘려, 일반 `overflow:auto` 컨테이너로 우회(코드 주석).
- 에이전트 결과는 2000자(`COLLAPSE_AT`) 초과 시 잘린 채 `…` 표시 + "전체 보기" 버튼으로 펼침.
- `TraceTimeline`: 부모 task가 결과에 없으면 root로 취급, 순환/누락 span은 끝에 root로 붙임. `started_at` 없는 legacy span은 점선 테두리 + 상대 막대.
- 그리드 정렬/검색은 클라이언트 측(로드된 100건 한정).
