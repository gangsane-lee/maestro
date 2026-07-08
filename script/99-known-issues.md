# 99 · 알려진 이슈 · 누락 기능 · 고도화 로드맵

전체 코드 감사(2026-06-15) 결과를 우선순위로 정리. **이번 세션에서 수정한 항목은 ✅**, 남은 항목은 권고.

---

## A. 보안 — 외부(모바일) 노출 전 반드시 선결

현재 서버는 `127.0.0.1` 바인딩이라 무인증이 "로컬 전용"으로 가려져 있다.
**`--host 0.0.0.0`/터널/리버스프록시로 외부에 여는 순간 아래가 실제 취약점이 된다.**

| # | 이슈 | 위치 | 심각도 | 상태 |
|---|---|---|---|---|
| A1 | **전체 API 서버측 인증 전무.** `POST /api/missions`는 `exec_mode=auto`로 임의 Bash/파일쓰기 실행 가능 → 외부 호출 시 원격 코드 실행(RCE) | `web/main.py`, `routes/missions.py` | 치명 | ⬜ 권고 |
| A2 | **ADMIN 인증이 클라이언트 전용.** `verify`가 토큰을 발급하지 않아, 보호 엔드포인트(에이전트 override/disabled, change-password)를 verify 없이 직접 호출 가능 | `routes/admin.py`, `pages/Admin.tsx` | 치명 | ⬜ 권고 |
| A3 | `open-path` 경로 검증 없음 → 임의 경로 탐색기 오픈 | `routes/system.py` | 높음 | ✅ **수정됨** (허용 루트 화이트리스트 적용) |
| A4 | WS `_recv_loop` 무제한 수신 + CORS `allow_credentials=True`+와일드카드 → 외부 노출 시 DoS/CSRF 표면 | `routes/missions.py`, `main.py` | 중 | ⬜ 인증과 세트로 |

**권고 순서**: ① 모든 `/api/*` + WS에 토큰/세션 인증 미들웨어(`X-API-Key` 또는 서명 쿠키) → ② 스케줄러·텔레그램 자기-호출은 localhost/내부 토큰 우회 → ③ 외부 접속은 TLS 리버스프록시(또는 Tailscale/Cloudflare Access) 뒤에서만 → ④ CORS origin 정확히 화이트리스트.

---

## B. 정확성 버그

| # | 이슈 | 위치 | 심각도 | 상태 |
|---|---|---|---|---|
| B1 | 7일 통계가 `started_at IS NULL`(v3 이전·예외 결과) 행을 누락 | `core/storage.py`, `routes/stats.py` | 높음 | ✅ 부분 — 예외 `AgentResult`에 `started_at`/`span_id` 주입. (통계 쿼리 `COALESCE`는 미적용) |
| B2 | **타임존 불일치** — "오늘 사용량/일별 차트"는 UTC 자정, 스냅샷·리셋 카운트다운은 로컬(KST). KST 새벽 미션이 전날로 분류 | `storage.get_today_stats`, `stats.py`, `usage.py` | 높음 | ⬜ 권고 (KST 통일) |
| B3 | **재시작 시 진행 중 미션 WS 영구 멈춤** — 큐/태스크가 프로세스 메모리에만 존재. 워치독 복구(5분) 시 클라이언트가 `mission_done`을 못 받음 | `web/ws.py`, `mission_runner.py` | 높음 | ⬜ 권고 (프런트 WS 끊김 시 `GET /api/missions/{db_id}` 폴백 폴링) |
| B4 | 예약/즉시실행 `run_now`가 raw `create_task` → GC가 회수해 예외 소멸 + 연타 중복 | `routes/schedules.py` | 중 | ✅ **수정됨** (`_spawn` 경유로 참조보관+예외로깅) |
| B5 | 오케스트레이터가 task_graph 없이도 content만 있으면 `success=True` → 하위작업 0개인 "조용한 부분 실패" | `agents/executor.py`, `commander.py` | 중 | ⬜ 권고 (task_graph 부재 시 success=False 강등) |
| B6 | 토픽 피드 `published_ts = ts or 0.0` → 파싱 실패 기사가 정렬 맨 뒤로, 48h 필터 우회 여지 | `core/news.py` | 중 | ⬜ 권고 |

---

## C. 누락 / 반쪽 기능

| # | 이슈 | 위치 | 상태 |
|---|---|---|---|
| C1 | `trades` 테이블(v10)에 **쓰기 API가 없음** → 사실상 read-only 반쪽 기능. 라우트가 `storage._conn` 직접 접근(레이어 위반) | `routes/portfolio.py` | ⬜ 권고 (`storage.list_trades()`/`add_trade()` 추가) |
| C2 | 자산·증권 자동 스냅샷 **주기(N일)** 설정 부재 | ADMIN | ✅ **추가됨** (`snapshot_every_days`, 0=끔) |
| C3 | OTLP export(Phase 6)는 코드만 존재, env 미설정 시 비활성 | `core/otel_export.py` | 선택 (의도된 미사용) |

---

## D. 고도화 (성능·일관성)

| # | 항목 | 위치 |
|---|---|---|
| D1 | `replace_holding_snapshots`/`reorder_assets` 루프 내 개별 execute → `executemany` 일괄 | `core/storage.py` |
| D2 | `compute_balance`가 자산탭·증권탭·스냅샷에서 KIS+yfinance 중복 호출 → 1회 계산 후 공유 | `routes/portfolio.py`, `routes/assets.py` |
| D3 | `storage.initialize()`의 v1 호환 ALTER가 마이그레이션 러너와 이중 관리 | `core/storage.py` |
| D4 | 광범위한 `except Exception: pass` — 특히 `main.py`의 `except (CancelledError, Exception)`는 로깅 추가 권장 | 다수 |
| D5 | `agents/registry.py` 1100줄 단일 파일 — 도메인별 분할 검토 | `agents/registry.py` |

---

## E. 정리 후보 (불필요 파일/코드)

> 코드베이스는 전반적으로 깨끗(주석처리 코드·디버그 print·미사용 의존성 거의 없음).

| 항목 | 위치 | 비고 |
|---|---|---|
| 구 아키텍처 문서 4종(86KB) | `docs/archive/ARCHITECTURE*.md`, `AGENT_ARCHITECTURE_GUIDE.md` | CLAUDE.md가 "역사 참고용"으로 명시 → **삭제 전 확인 필요** (현행 정보는 SYSTEM_OVERVIEW.md/PHASE_HISTORY.md) |
| `_require_storage()` 6개 라우트 중복 | `routes/*.py` | `routes/_utils.py`로 통합 가능(외부계약 무관, 초기화 흐름 변경 동반) |
| 프런트 `timeAgo`/`hhmm` 유틸 | `pages/NewsFeed.tsx` | 공용 유틸로 추출 가능(경미) |

---

## 이번 세션 수정 요약

- ✅ 자산·증권 자동 스냅샷 **주기(N일마다, 0=끔)** ADMIN 설정 추가 (C2)
- ✅ `open-path` 허용 루트 검증 (A3)
- ✅ `run_now` `_spawn` 적용 (B4)
- ✅ 예외 `AgentResult`에 `started_at`/`span_id` 주입 (B1 부분)
- ✅ parser 주석/코드 불일치 정정 (D 관련)

_나머지 ⬜ 항목은 영향·범위가 커 사용자 결정 후 진행 권장. 특히 A1·A2는 모바일 노출 전 최우선._
