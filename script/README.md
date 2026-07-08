# MAESTRO 문서 (`script/`)

이 폴더는 MAESTRO 시스템을 **탭 단위로 빠르게 파악**하기 위한 설계 문서 모음이다.
코드를 직접 열기 전에 이 문서로 "어떤 탭이 어떤 API를 호출하고, 백엔드의 어떤 로직·DB로 처리되는지"를 한눈에 본다.

> 최신 전체 구조 요약은 루트의 [`SYSTEM_OVERVIEW.md`](../SYSTEM_OVERVIEW.md), 변경 이력은 [`PHASE_HISTORY.md`](../PHASE_HISTORY.md), 작업 규칙은 [`CLAUDE.md`](../CLAUDE.md) 참조. 이 폴더는 그 위에 **탭별 관점**을 더한다.

## 문서 목록

| 파일 | 내용 |
|---|---|
| [00-architecture.md](./00-architecture.md) | 전체 아키텍처 — 계층·데이터 흐름·에이전트 28종·DB/마이그레이션·실행 방법 |
| [01-dashboard.md](./01-dashboard.md) | 대시보드 (`/`) |
| [02-mission-control.md](./02-mission-control.md) | 채팅/미션 제어 (`/mission`) |
| [03-schedules.md](./03-schedules.md) | 예약 미션 (`/schedules`) |
| [04-news.md](./04-news.md) | 뉴스 브리핑 (`/news`) |
| [05-newsroom.md](./05-newsroom.md) | 뉴스룸 (`/news-feed`) |
| [06-portfolio.md](./06-portfolio.md) | 증권 포트폴리오 (`/portfolio`) |
| [07-assets.md](./07-assets.md) | 자산 관리 (`/assets`) |
| [08-history.md](./08-history.md) | 히스토리 (`/history`) |
| [09-agents.md](./09-agents.md) | 에이전트 (`/agents`) |
| [10-usage.md](./10-usage.md) | 비용/사용량 (`/usage`) |
| [11-admin.md](./11-admin.md) | ADMIN |
| [99-known-issues.md](./99-known-issues.md) | 알려진 이슈·누락 기능·고도화 로드맵 (코드 감사 결과) |

## 각 탭 문서의 공통 구조

1. **목적** — 이 탭이 해결하는 것
2. **화면/주요 기능**
3. **프런트엔드** — 파일·주요 컴포넌트·상태(Context/localStorage)
4. **호출 API** — 프런트 → 백엔드 엔드포인트 표
5. **백엔드 처리** — 라우터 파일·핵심 함수·DB 테이블
6. **데이터 흐름 / 주의사항**

## 빠른 시작

- 백엔드 기동(멱등 재기동): `build/start_backend_service.ps1` — 8000 포트 점유 시 옛 프로세스 종료 후 재기동 필요할 수 있음.
- 프런트 빌드: `cd frontend && npm run build` (tsc 포함). UI는 Edge 앱 모드 런처(`launcher/`)로 진입.
- 회귀 검증: `build/verify_commander.py`, `build/verify_routes.py` 등.

_생성: 2026-06-15 · 코드 재점검·문서화 작업 산출물._
