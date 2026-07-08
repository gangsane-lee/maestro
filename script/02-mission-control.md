# 채팅 / 미션 컨트롤 (`/` 메인 탭)

## 목적
자연어로 미션을 입력하면 Commander가 28종 에이전트로 자동 분해·실행하는 MAESTRO의 메인 실행 화면. 입력 → 파싱 → TaskGraph 생성 → phase별 실행 → WebSocket으로 실시간 진행을 스트리밍한다.

## 화면 / 주요 기능
- 멀티 탭(최대 8개): 탭마다 독립 세션. Ctrl+T 새 탭, Ctrl+W 닫기, Ctrl+Tab 순환.
- 입력창: `@`=에이전트 지정, `/`=슬래시 명령(`/clear` `/effort:` `/model:` `/tpl:` 등), `↑↓`=프롬프트 히스토리, Enter 실행 / Shift+Enter 개행.
- 헤더: Model(자동/Opus/Sonnet/Haiku), Effort(balanced~ultracode) 셀렉트. 실행 중 Cancel 버튼.
- 실행 모드 4종(Shift+Tab 순환): `auto`(Full Auto) · `auto_edit`(Edit Auto) · `plan` · `ask`. 권한 토글(일반/최상위 권한 = `allow_all`).
- 우측 파이프라인 패널: Running 카드 + phase별 에이전트 카드(상태·비용), 진행률 바, 누적 Cost.
- 결과 배너 + "크게 보기" 모달(Markdown 렌더). 완료 시 WebAudio 차임 + 백그라운드면 데스크톱 알림.

## 프런트엔드
- 파일: `frontend/src/pages/MissionControl.tsx` (메인), 하위: `PulseDot`, `useMissionDropdown`(`features/mission/`), `MarkdownView`.
- 상태/저장:
  - `MissionTabsContext`(`contexts/missions.tsx`) — 탭 배열·activeTabId·`patchTab`/`addTab`/`closeTab`, WS 해제 ref Map. 네비게이션 간 유지(Context 기반, 미persist).
  - `ActiveMissionsContext` — `setAgentRunning`으로 실행 중 에이전트 전역 표시.
  - localStorage: `promptHistory`(최근 50), `lastMissionSettings`(model·effort·execMode·permissionLevel 마지막값 → 새 탭 기본값), 미션 템플릿(`loadTemplates`/`saveTemplates`).

## 호출 API
| 메서드 · 경로 | 용도 |
|---|---|
| POST `/api/missions` | 미션 시작 → `{mission_id, db_id}` 반환 |
| WS `/api/missions/{mission_id}/ws` | 진행 이벤트 실시간 수신 |
| DELETE `/api/missions/{mission_id}/cancel` | 미션 취소 |
| GET `/api/missions/{db_id}` | 완료 후 결과 전문 조회(배너 요약 교체) |
| POST `/api/system/open-path` | 저장된 리포트 경로 열기(웹 폴백) |

POST 본문: `mission`, `model_override`, `effort`, `allow_all`(권한=max), `exec_mode`, `context_mission_ids`(탭 이전 대화 맥락).

## 백엔드 처리
- 라우터: `src/maestro/web/routes/missions.py` (prefix `/api/missions`).
- `start_mission`: `issue_mission_id()` + `new_trace_id()` 발급 → `insert_draft_if_possible`로 DB draft 즉시 삽입 → `exec_mode`+`allow_all`로 `permission_mode` 결정(`auto`/allow_all → `bypassPermissions`, 그 외 `acceptEdits`) → exec_mode별 프롬프트 prefix 부착 → 프로젝트 메모리·이전 탭 맥락 주입 → `spawn_mission`.
- `web/mission_runner.py`: `spawn_mission`이 동시 미션 세마포어(`MAX_CONCURRENT_MISSIONS` 기본 3) 안에서 telemetry context(`mission_id`/`trace_id`)로 감싸 백그라운드 태스크 실행. 실행/대기 스냅샷(`_running`/`_waiting`)도 보관.
- `_run_mission_bg`: 미션별 `InProcessMessageBus` 생성 + `make_ws_forwarder(queue)`를 subscribe → `Commander.run()` 호출 → 결과(trace/span 포함 row)로 `complete_mission`(draft 있으면) 또는 `save_mission`. 취소/예외 시 fallback emit + DB 마감.
- `commander/commander.py`: `EventEmitter`가 bus 단일 경로로 이벤트 발행. `classify()` fast-path면 파서 생략·`general` 단독 실행, 아니면 `mission_router`(haiku)가 분류·계획 → `TaskGraph`. phase 루프에서 ① 오케스트레이터 출력으로 sub-phase 동적 확장(`graph_updated`) ② 결과 자동 컨텍스트 주입(`AUTO_CONTEXT_MAP`) ③ risk_manager REJECTED 시 strategy→backtester→risk 재실행(`risk_retry`) ④ critical 실패 시 1회 adaptive replan(`replanned`).
- DB 테이블 / 저장: `missions`(draft→완료, `trace_id`·`source`·`working_dir` 컬럼) + `agent_results`(task별 `trace_id`/`span_id`/`parent_task_id`/`started_at`). 리포트 파일은 `save_report`로 워크스페이스에 저장(`report_saved`).

## 데이터 흐름
1. 사용자 입력 → `submit()` → POST `/api/missions` → `{mission_id, db_id}`.
2. `connectMissionWs(mission_id, handleEvent)`로 WS 연결.
3. 백엔드: `spawn_mission`(세마포어) → `_run_mission_bg` bus 구독 → `Commander.run` 이벤트를 bus→`ws_forwarder`→queue→WS로 전달.
4. 프런트 `handleEvent`가 13개 이벤트로 탭 상태 갱신: `parsing`(Analyzing) → `graph`(phase·총 task 수, 카드 생성) → `graph_updated`(동적 추가) → `phase_start` → `agent_start`(running) → `agent_progress`(thinking/tool_use/tool_result/task_progress/text_delta 스트림) → `agent_done`(✓/✗·비용·duration) → `risk_retry`/`replanned`(조건부) → `mission_done`(결과 배너·차임·알림) → `report_saved`(경로 링크). `error`/`cancelled`로 종료.
5. `mission_done` 후 `getMission(db_id)`로 결과 전문 fetch → 배너 요약 교체(truncate `…` 해소).

## 주의사항 / 알려진 이슈
- WebSocket 이벤트 13종은 외부 계약(페이로드 키 불변). 추가는 허용, 기존 변경 금지.
- `mission_done` 직후 `report_saved`가 후행 발행되므로 WS를 즉시 닫지 않고 `_drain_tail`(5초)로 drain — 안 하면 리포트 경로 유실.
- WS는 25초 무이벤트 시 `ping` 전송(연결 유지). 프런트는 `ping`을 무시.
- 동시 미션 상한 기본 3(8GB RAM 보호) — 초과분은 대기열에서 세마포어 획득까지 대기.
- 결과 표시 상한 60,000자(`RESULT_DISPLAY_MAX`) 초과 시 잘리고 전체는 히스토리/리포트 파일 참조.
- 탭은 Context에만 존재 — 앱 재시작 시 초기화(설정 4종만 localStorage 복원).
