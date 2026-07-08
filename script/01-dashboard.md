# 대시보드 (`/` , `/dashboard`)

## 목적
시스템 전체 상태를 한 화면에 집계해 보여주는 홈 탭. 백엔드·봇·스케줄러 헬스, 계정/일일 비용, 에이전트 실행 현황, 미션 대기열, 오늘의 브리핑, 최근 7일 비용·인사이트, 최근 미션을 폴링으로 실시간 갱신한다.

## 화면 / 주요 기능
- 상단 **상태 스트립**(`StatusStrip`): 백엔드 uptime, 텔레그램/스케줄러 점등, 실행 N/한도, 디스크 여유(8GB↓ 경고·4GB↓ 위험), RAM%. 백엔드 무응답 시 "워치독 5분 내 복구" 문구.
- **사용량·비용 타일 6종**(`UsageTiles`): 세션 한도(5h)·주간 한도(계정 API), 오늘 비용·최근 7일 비용(stats.daily 합산), 성공률, 전체 미션 수.
- **에이전트 현황 보드**(`AgentStatusBoard`): 도메인별(general/dev/invest/wealth) 그리드, 상태 점(실행/대기/비활성), 접기 상태 localStorage 보존.
- 동시 실행 한도 초과 시 **미션 대기열** 카드, 실행 중이면 **활성 에이전트 라이브 칩**.
- **오늘의 브리핑**(`BriefingWidget`), **최근 7일 일별 비용 막대 차트**(DevExtreme), **최근 미션 그리드**(상위 10건, 행 클릭 → 히스토리, 재실행 버튼), **인사이트 패널**(`InsightPanel`: 도메인 분포 + 비용 TOP 에이전트).

## 프런트엔드
- 파일: `frontend/src/pages/Dashboard.tsx` (주요 컴포넌트: `StatusStrip`, `UsageTiles`, `AgentStatusBoard`, `BriefingWidget`, `InsightPanel` — `components/dashboard/Widgets.tsx`, `components/dashboard/AgentStatusBoard.tsx`)
- 상태/저장:
  - `ActiveMissionsContext`에서 `runningAgents`, `allAgents` 구독.
  - 비활성 에이전트 집합은 `getJSON(STORAGE_KEYS.disabledAgents, [])` (lib/storage).
  - `AgentStatusBoard` 접힘 상태: localStorage `maestro_agentboard_collapsed`.
  - 폴링 주기: Dashboard 본체 10초(활성 미션 있으면 4초), `StatusStrip` 30초, `UsageTiles`/`BriefingWidget` 60초. 각 위젯이 자기 폴링을 소유.

## 호출 API
| 메서드 · 경로 | 용도 |
|---|---|
| GET `/api/stats` | 총비용·총미션·성공률·일별 7일·에이전트별 통계 (`api.getStats`) |
| GET `/api/missions?limit=100` | 최근 미션 목록 (`api.listMissions`) |
| GET `/api/stats/queue` | 대기열 스냅샷 (`api.getQueueState`) |
| GET `/api/stats/health` | uptime·텔레그램·스케줄러·디스크/RAM (`api.getHealth`, StatusStrip) |
| GET `/api/usage` | 계정 한도 + 일일 비용 타일 (`api.getUsage`, UsageTiles) |
| GET `/api/news/*`, `/api/schedules` | 브리핑 위젯 (`BriefingWidget`) |

## 백엔드 처리
- 라우터: `src/maestro/web/routes/stats.py` (prefix `/api/stats`)
- 핵심 함수/로직:
  - `get_stats()`: `total_cost()`·`count_missions()` DB 집계, 성공률은 최근 1000개 샘플, 최근 7일은 `recent_missions_since(cutoff)`로 SQL 필터 후 Python 일별 집계, `agent_stats_since(cutoff)`로 에이전트별 통계. `StatsSchema` 반환.
  - `queue_state()` → `get_queue_state()` (mission_runner). `health_state()`: `_started_at` 기반 uptime, `telegram.bot.is_polling()`, `scheduler_alive()`, `shutil.disk_usage("C:\\")`, ctypes `GlobalMemoryStatusEx`로 RAM%.
  - `active_state()` (`/api/stats/active`): `core.activity.active_agents()` 글로벌 스냅샷.
- DB 테이블 / 저장: 읽기 전용. `missions`(started_at, total_cost, success), `agent_results`(에이전트별 비용/카운트). 스토리지는 `MissionStorage` 주입.

## 데이터 흐름
미션 실행/완료 → `MissionStorage`가 `missions`/`agent_results`에 기록 → 프런트 위젯이 각자 주기로 stats/queue/health/usage 폴링 → React state 갱신 → 타일·차트·그리드 리렌더. 활성 미션은 `ActiveMissionsContext`(별도 active 폴링)로 채워 폴링 주기를 4초로 단축.

## 주의사항 / 알려진 이슈
- `health_state`는 `C:\` 디스크와 Windows ctypes RAM에 의존 — Windows 전용. RAM 조회 실패 시 `null` 반환, 스트립에서 항목 숨김.
- 계정 한도 타일은 `account.available=false`면 `—`로 표시(계정 연동 실패해도 화면 유지). claude_usage 90초 캐시 영향으로 즉시 반영 안 될 수 있음.
- 성공률은 전체가 아닌 **최근 1000개 표본** 기준 근사치.
- 위젯마다 폴링이 독립이라 동일 데이터(usage 등)를 여러 위젯이 중복 호출할 수 있음.
- 최근 7일 비용 차트/타일은 `stats.daily`를 UTC 날짜 키(`%Y-%m-%d`)로 집계 — "오늘 비용"은 프런트의 `toISOString` 날짜와 매칭(시간대 경계에서 어긋날 여지).
