# 비용 현황 (`/usage`)

## 목적
두 가지 사용량을 한 화면에 보여주는 탭: (1) 연동된 Claude 계정의 **실제 플랜 한도**(claude.ai 설정 화면과 동일한 세션/주간 사용률), (2) MAESTRO가 오늘 실행한 미션의 **API 비용 집계**(일일 한도 대비).

## 화면 / 주요 기능
- **플랜 사용량 한도 카드**: 계정 연동 시 한도 바 4종 — 현재 세션(5시간), 주간(모든 모델), 주간 Sonnet, 주간 Opus. 각 바는 `LimitBar`로 `pct`%·재설정 시각·잔여 시간(1분마다 자가 tick) 표시. 색상은 70%↑ 주황·90%↑ 빨강. `stale`이면 "일시적 조회 제한 — n시 기준 값" 경고. 미연동 시 안내 문구.
- **안내 배너**: 아래는 계정 한도와 별개인 미션 API 비용 집계임을 명시.
- **요약 타일 4종**: 플랜 설정·배수·오늘 사용률·오늘 미션 수.
- **오늘 누적 API 비용 바**: `used_cost_usd` / `limit_usd`, 자정 기준 초기화.
- **상세 정보 표**: 사용 비용·일일 한도·남은 비용·오늘 미션 수·초기화 시간.
- 하단 마지막 업데이트 시각 + 수동 새로고침.

## 프런트엔드
- 파일: `frontend/src/pages/Usage.tsx` (주요 컴포넌트: 내부 `LimitBar`, 요약 타일·비용 바·상세 표)
- 상태/저장:
  - 로컬 상태만(Context·localStorage 없음): `usage`(UsageInfo), `lastUpdated`, `loading`. `LimitBar`는 잔여 시간 갱신용 `now` tick 상태를 자체 보유.
  - 폴링: 최초 `fetchUsage` + `setInterval` 60초. `LimitBar`는 별도 60초 tick으로 fetch 없이 잔여 시간 감소.

## 호출 API
| 메서드 · 경로 | 용도 |
|---|---|
| GET `/api/usage` | 일일 비용 집계 + Claude 계정 한도(account) 통합 응답 (`api.getUsage`) |

## 백엔드 처리
- 라우터: `src/maestro/web/routes/usage.py` (prefix `/api/usage`)
- 핵심 함수/로직:
  - `get_usage()`: `storage.get_today_stats()`로 오늘 {count, cost} → `used_pct = min(100, cost/DAILY_LIMIT_USD*100)`. 자정까지 잔여로 `reset_str`/`reset_seconds` 계산. `fetch_account_usage()`로 계정 한도 병합. 플랜명은 계정 연동 시 실제 tier 우선, 아니면 `PLAN_NAME` env.
  - 환경변수: `PLAN_NAME`(기본 "Max"), `PLAN_MULTIPLIER`(기본 "20x"), `DAILY_LIMIT_USD`(기본 50.0).
  - `core/claude_usage.py::fetch_account_usage()`: `~/.claude/.credentials.json`의 OAuth `accessToken`을 읽어 `GET https://api.anthropic.com/api/oauth/usage` 호출. 응답 `five_hour`/`seven_day`/`seven_day_sonnet`/`seven_day_opus`를 `_window()`로 {pct, resets_at} 정규화. 플랜은 `_plan_from_tier`로 `default_claude_max_20x → "Max (20x)"`. 90초 모듈 캐시, 429 시 ≥180초 쿨다운(Retry-After 존중), 모든 실패는 마지막 성공값을 `stale`로 유지하거나 `available:false`로 강등.
- DB 테이블 / 저장: `missions`(오늘 비용·미션 수 집계, 읽기 전용). 계정 한도는 DB 아닌 외부 OAuth API. 토큰은 읽기만 하고 어디에도 기록하지 않음(Authorization 헤더 제외).

## 데이터 흐름
프런트 60초 폴링 → `/api/usage` → 백엔드가 (로컬) `get_today_stats` 비용 집계 + (외부) `fetch_account_usage` 계정 한도를 한 응답으로 합성 → 계정 호출은 90초 캐시/쿨다운으로 보호 → 프런트가 비용 바·타일·한도 바 렌더. 한도 바 잔여 시간은 fetch 없이 `LimitBar`의 1분 tick으로 감소.

## 주의사항 / 알려진 이슈
- 계정 한도는 Claude CLI 로그인이 선행돼야 함 — 미로그인/토큰 만료 시 `available:false` 또는 stale("미션 실행 시 자동 갱신"). 토큰 갱신은 여기서 시도하지 않고 다음 미션 실행에 위임.
- `DAILY_LIMIT_USD`는 임의 설정값(기본 $50) — 실제 청구가 아니라 자체 일일 한도 기준. 자정(로컬 시각) 기준 초기화.
- 90초 캐시 + 60초 폴링이라 새로고침을 눌러도 계정 수치는 최대 ~90초 지연될 수 있음.
- `weekly_sonnet`/`weekly_opus`는 응답에 없으면 `None` → 해당 한도 바는 렌더 안 됨.
- Windows 사용자 홈의 `~/.claude/.credentials.json` 경로에 의존.
