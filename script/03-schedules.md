# 예약 미션 (`/schedules`)

## 목적
정해진 주기(매일/매주/간격)에 MAESTRO 에이전트가 미션을 자동 실행하도록 예약·관리하는 화면. 완료 시 텔레그램으로 결과 요약을 보낼 수 있다(예: 매일 아침 시장 브리핑).

## 화면 / 주요 기능
- 예약 목록: 이름·주기 라벨·텔레그램 알림 표시·일시정지 상태·미션 내용(200자 미리보기)·다음/마지막 실행 시각.
- 생성 폼(토글): 이름, 주기(daily/weekly/interval), 시각(time) 또는 요일(dow, weekly) 또는 분 간격(minutes, interval ≥5), 미션 내용, 텔레그램 알림 체크.
- 항목별 액션: "지금 실행"(즉시 1회), "일시정지/재개"(enabled 토글), "삭제"(확인 후).
- 30초마다 목록 자동 갱신(`setInterval`).

## 프런트엔드
- 파일: `frontend/src/pages/Schedules.tsx`. 단일 컴포넌트(폼 + 목록 인라인).
- 상태/저장:
  - `items`(예약 목록), `error`, `showForm`, `busy`.
  - 폼 상태: `name`/`mission`/`stype`/`time`/`dow`/`minutes`/`notify`.
  - localStorage 미사용 — 모든 상태는 백엔드 DB. 30초 폴링으로 동기화.
- 헬퍼: `scheduleLabel`(주기 → 한국어 라벨), `formatTs`(epoch → ko-KR 표기).

## 호출 API
| 메서드 · 경로 | 용도 |
|---|---|
| GET `/api/schedules` | 예약 목록 조회 |
| POST `/api/schedules` | 예약 생성 |
| PATCH `/api/schedules/{id}` | 예약 수정(이름·미션·주기·enabled 등) |
| DELETE `/api/schedules/{id}` | 예약 삭제 |
| POST `/api/schedules/{id}/run` | 즉시 1회 실행(주기 미변경) |

POST 본문: `name`, `mission`, `schedule_type`, `schedule_value`(daily=`{time}` / weekly=`{dow,time}` / interval=`{minutes}`), `notify_telegram`, (옵션) `working_dir`/`model`/`effort`.

## 백엔드 처리
- 라우터: `src/maestro/web/routes/schedules.py` (prefix `/api/schedules`, v5 신설 — 추가 계약).
- `create_schedule`: `schedule_type` 검증(daily/weekly/interval) → `compute_next_run`으로 다음 실행 시각 계산(None이면 400) → `storage.create_schedule`.
- `update_schedule`: `exclude_unset` 필드만 패치. 주기 변경 시 `next_run_at` 재계산. 재활성화 시 `next_run_at`이 과거면 재계산.
- `run_now`: `_spawn(_run_scheduled(sched), label)` — 즉시 1회 실행, 스케줄 주기는 건드리지 않음.
- 스케줄러(`web/scheduler.py`): maestro-web lifespan에서 `scheduler_loop`가 30초(`_POLL_SEC`) 폴링.
  - `due_schedules(now)` 조회 → 각 건마다 **먼저** `next_run_at`/`last_run_at` 갱신(중복 트리거 방지) → `_spawn(_run_scheduled(sched))`.
  - `_run_scheduled`: 자기 자신의 HTTP API(`POST /api/missions`, `source='schedule'`)를 호출 → WS로 완료까지 추적(최대 2시간) → `notify_telegram`이면 결과 요약 텔레그램 전송. 웹/텔레그램과 동일 파이프라인(세마포어·trace·프로젝트 메모리)을 그대로 탄다.
  - `compute_next_run`: interval=now+분, daily=오늘 HH:MM(지났으면 +1일), weekly=해당 요일 HH:MM(월=0). 잘못된 스펙은 None → 해당 스케줄 자동 비활성화.
  - `_spawn`: 백그라운드 태스크 참조 보관(`_bg_tasks`) + done 콜백에서 예외 구조화 로깅(raw `create_task`는 GC가 회수해 예외 소멸하는 함정 회피).
  - 스케줄러 루프는 뉴스 워치·자산/증권 일일 스냅샷도 함께 처리.
- DB 테이블 / 저장: `scheduled_missions`(id·name·mission·schedule_type·schedule_value(JSON)·enabled·working_dir·model·effort·notify_telegram·last_run_at·next_run_at·created_at).

## 데이터 흐름
1. 사용자 생성 → POST `/api/schedules` → `compute_next_run`으로 `next_run_at` 산출 후 저장 → 폼 닫고 `refresh`.
2. lifespan 스케줄러 30초 폴링 → due 항목 발견 → next_run 갱신 후 `_run_scheduled` spawn.
3. `_run_scheduled` → POST `/api/missions`(source=schedule) → WS 추적 → 완료 시 미션 상세(`/api/missions/{db_id}`)에서 결과 전문 구성 → 텔레그램 알림.
4. "지금 실행" → POST `/api/schedules/{id}/run` → `_spawn(_run_scheduled)` 즉시 1회(주기 불변).

## 주의사항 / 알려진 이슈
- `next_run_at`을 실행 **전에** 먼저 갱신하므로 미션이 오래 걸려도 중복 트리거 없음.
- interval 최소 5분(프런트 가드) / 백엔드 `compute_next_run`은 최소 1분으로 클램프.
- weekly의 `dow`는 월=0..일=6 (Python weekday와 동일).
- 예약 미션 1건 WS 대기 상한 2시간(`_WS_TIMEOUT_SEC=7200`), aiohttp 전체 타임아웃은 제거.
- 잘못된 schedule_value로 `next_run`이 None이 되면 폴링 루프가 해당 스케줄을 자동 비활성화(`enabled=False`).
- 텔레그램 알림 본문은 send_notification이 4096자 기준 자동 분할(별도 truncate 없음).
- 실행 경로가 자기 자신의 HTTP API라 백엔드(8000 포트)가 떠 있어야 동작(`MAESTRO_URL` 환경변수로 override).
