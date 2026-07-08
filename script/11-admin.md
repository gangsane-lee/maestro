# ADMIN (`/admin`)

## 목적
시스템 관리 탭. 잠금 비밀번호로 입장한 뒤 좌측 탭(내비) 순서·표시, 에이전트 활성/모델/턴 설정, 증권·자산 자동 스냅샷 시각·주기, 비밀번호 변경을 한다. 비밀번호는 증권 탭 잠금 해제와 동일하게 쓰인다.

## 화면 / 주요 기능
- 입장 게이트: 비밀번호 입력 → `/api/admin/verify` 검증. 성공해야 서브탭이 보인다(검증된 평문 `currentPw`는 비밀번호 변경 시 current로 재사용).
- 서브탭 4개(순서 고정, 비밀번호가 마지막):
  - **🗂 탭 관리**(nav): 좌측 내비 순서 이동(▲▼)·표시/숨김 토글·기본값 복원. 대시보드·ADMIN은 `locked`라 항상 표시·이동만 가능.
  - **🤖 에이전트**(agents): 도메인별(일반/코딩/주식/자산관리) 에이전트 ON/OFF, 모델 선택(자동/Opus 4.8/Sonnet 4.6/Haiku 4.5), 최대 턴(max_turns) 설정·기본값 복원. 라우터·대표·general·리스크 매니저는 잠겨 비활성 불가.
  - **📈 증권 데이터**(data): 자동 스냅샷 주기·시각 설정(증권·자산 공통).
  - **🔒 비밀번호**(password): 잠금 비밀번호 변경.

## 프런트엔드
- 파일: `frontend/src/pages/Admin.tsx` — `Admin`(게이트+서브탭), `NavManager`, `AgentSettings`, `SnapshotSettings`, `PasswordChange`.
- 상태/저장:
  - 입장 상태(`unlocked`)는 컴포넌트 state만 — 새로고침 시 재입장 필요(증권 탭과 달리 sessionStorage 미사용).
  - 내비 설정: localStorage `maestro_nav_config`(`lib/navConfig.ts`의 `loadNavConfig`/`saveNavConfig`), 저장 시 `NAV_CHANGED_EVENT` 디스패치로 좌측 즉시 반영. 마스터 정의 `NAV_MASTER`가 단일 출처.
  - 에이전트 비활성 목록은 **백엔드가 source of truth**, localStorage(`STORAGE_KEYS.disabledAgents`)는 표시 캐시로 동기화.
- 자동 스냅샷(`SnapshotSettings`):
  - `getSnapshotConfig`로 `snapshot_time`(HH:MM)·`snapshot_every_days` 로드.
  - 주기 select: 매일(1)/격일(2)/매주(7)/매월(30)/자동 끔(0). 0이면 시각 입력 비활성.
  - 저장 전 검증: 시각 정규식 `^([01]\d|2[0-3]):[0-5]\d$`, 주기 0~365 정수. 라벨 예: "매주 · 15:40".

## 호출 API
| 메서드 · 경로 | 용도 |
|---|---|
| POST `/api/admin/verify` | 입장/잠금 비밀번호 검증 |
| POST `/api/admin/change-password` | 비밀번호 변경(current+new) |
| GET/PUT `/api/portfolio/snapshot-config` | 자동 스냅샷 시각·주기 조회/저장 |
| GET `/api/agents` · 오버라이드/비활성 API | 에이전트 목록·모델·턴·활성 설정 |

(내비 순서·표시는 서버 호출 없이 localStorage로만 처리)

## 백엔드 처리
- 라우터: `src/maestro/web/routes/admin.py` (prefix `/api/admin`). `init(storage)` 주입, lifespan에서 `ensure_default`로 미설정 시 기본 비밀번호 `0000` 시드.
- 핵심 함수/로직(비밀번호 — PBKDF2):
  - `hash_password`: `pbkdf2_hmac("sha256", pw, salt16, 240_000)` → `"pbkdf2$<iter>$<salt_hex>$<hash_hex>"` 형식 저장(평문 미저장).
  - `verify_password`: 저장 문자열 파싱 후 `hmac.compare_digest`로 상수시간 비교.
  - `verify`: 미설정이면 503, 실패 시 `asyncio.sleep(0.6)`로 무차별 대입 완화 후 `{ok}` 반환.
  - `change_password`: current 검증(불일치 403) + new 4자 이상(미만 400) → 새 해시로 교체.
- 자동 스냅샷 설정(`portfolio.py`의 `snapshot-config`):
  - 키 `snapshot_time`(HH:MM, 기본 `00:00`)·`snapshot_every_days`(기본 1, 0=끔, 최대 365).
  - `set_snapshot_config`(PUT): `_valid_hhmm` 검증, 주기 범위 검증 후 app_settings 저장.
  - 실행: `web/scheduler.py` `scheduler_loop`가 30초마다 `_get_snapshot_cfg`로 시각·주기를 읽어, `every_days>=1` && 오늘 미기록 && 현재시각 ≥ 설정시각 && `_snapshot_due`(마지막 스냅샷 이후 N일 경과)일 때 `_take_daily_snapshot` 발화 → 증권(`take_snapshot`)·자산(`take_networth_snapshot`) 스냅샷을 함께 기록. `_snap_done_date` 가드로 중복 방지(증권 실패 시 재시도 허용).
- DB 테이블 / 저장: `app_settings` 키 `portfolio_pass_hash`(PBKDF2), `snapshot_time`, `snapshot_every_days`.

## 데이터 흐름
1. 입장 → POST `/api/admin/verify` → ok → 서브탭 노출, `currentPw` 보관.
2. 탭 관리 → localStorage 저장 + `NAV_CHANGED_EVENT` → 좌측 내비 실시간 갱신.
3. 에이전트 → 오버라이드/비활성 API 저장 → 다음 미션부터 적용(비활성은 라우팅에서 제외, general 대체).
4. 증권 데이터 → PUT `/api/portfolio/snapshot-config` → 스케줄러가 주기·시각 따라 증권+자산 스냅샷 자동 기록.
5. 비밀번호 변경 → PATCH 해시 교체 → 다음 잠금 해제부터 새 비밀번호.

## 주의사항 / 알려진 이슈
- 기본 비밀번호 `0000`은 최초 1회 시드 — 즉시 변경 권장. 비밀번호는 증권 잠금·ADMIN 입장에 공용.
- 인증은 ok 불리언만 반환(세션 토큰 없음). 127.0.0.1 전용 바인딩 전제의 개인용 보안 — 외부 노출 시 부적합.
- nav `locked` 항목(대시보드·ADMIN)은 숨김 토글 불가, 이동만 가능. 마스터에 새 탭이 추가되면 기존 순서 뒤에 자동 부착(`navConfig.ts`).
- 자동 스냅샷은 백엔드 프로세스가 떠 있어야 동작(스케줄러 루프). 주기 0이면 완전히 꺼지며 각 탭의 "📸 스냅샷" 수동 기록만 가능. 설정 시각 이후 첫 30초 틱에 발화하므로 정확히 그 시각은 아닐 수 있음.
- ADMIN 입장은 새로고침 시 풀린다(state-only) — 증권 탭 잠금(sessionStorage 유지)과 동작이 다름.
