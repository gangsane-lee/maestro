# MAESTRO

**Multi-Agent Execution, Synthesis & Task Routing Orchestrator**

자연어 미션을 LLM 에이전트 **28종**(라우터 1 + 오케스트레이터 4 + 워커 23)으로 자동
분해·실행하는 개인용 멀티 에이전트 데스크톱 앱. 미션을 입력하면 `mission_router`가 분류하고,
도메인 오케스트레이터(general / dev / invest / wealth)가 워커들에게 작업을 위임해 결과를 합성한다.

> 개인용 로컬 시스템입니다. claude-agent-sdk를 **MAX 계정 CLI 인증**으로 사용하며(API 키 미사용),
> KIS·텔레그램 자격증명 등 모든 시크릿은 `.env`(git 미추적)로만 관리합니다.

## 스택

| 레이어 | 기술 |
|---|---|
| 백엔드 | Python 3.12, FastAPI, asyncio, SQLite (마이그레이션 러너 내장) |
| 프런트엔드 | React 18, Vite, TypeScript, DevExtreme |
| LLM | claude-agent-sdk (MAX 계정 CLI 인증) |
| 외부 연동 | KIS OpenAPI(증권 잔고), yfinance(시세/지수/환율), Google News RSS, CNN Fear & Greed, Telegram Bot |
| 실행 | Edge 앱 모드 런처(`launcher/`) + Windows 작업 스케줄러 상시 백엔드 |

## 주요 기능

- **멀티 에이전트 오케스트레이션** — MessageBus / ContextBus / Telemetry 기반, 동시 미션 처리, trace 전파
- **증권 대시보드** — 실시간 보유종목·지수·시장심리, 일별 자산 스냅샷 추이(그래프+테이블)
- **텔레그램 봇** — 양방향 미션 통신, 이미지 첨부 처리, 결과 전문 분할 전송
- **예약 미션 / 뉴스 브리핑** — 스케줄러 기반 정기 실행
- **비용·사용량 추적** — 세션/주간 사용량 게이지, 미션별 과금

## 구조

```
src/maestro/
  agents/      에이전트 레지스트리·실행기 (registry.py = 28종 정의)
  commander/   미션 분해·라우팅·DAG·리스크 게이트
  core/        어댑터 계층 (claude/quotes/news/kis_client/storage/bus/telemetry)
  web/         FastAPI 앱·라우트·스케줄러·WebSocket
  telegram/    텔레그램 봇
  migrations/  SQLite 마이그레이션 (v1~v13)
frontend/      React/Vite UI
launcher/      Edge 앱 모드 런처
build/         검증 스크립트·서비스 등록
scripts/       dev 진단 유틸
docs/          문서 (archive/ = v1 레거시)
```

자세한 현재 구조는 [`SYSTEM_OVERVIEW.md`](./SYSTEM_OVERVIEW.md), 작업 규칙은 [`CLAUDE.md`](./CLAUDE.md),
변경 이력은 [`PHASE_HISTORY.md`](./PHASE_HISTORY.md) 참고.

## 실행

```powershell
# 의존성 설치 (프로젝트 내부 .venv)
poetry install

# 백엔드 (FastAPI :8000)
poetry run maestro-web --host 127.0.0.1 --port 8000

# 프런트엔드 빌드
cd frontend; npm install; npm run build

# UI (Edge 앱 창) — 백엔드 자동 보장 후 실행
.\run.ps1
```

`.env`는 `.env.example`을 복사해 작성한다(KIS·텔레그램 자격증명 등).

## 검증

```powershell
poetry run python -m compileall -q src/maestro     # 컴파일
poetry run ruff check src                            # 린트
poetry run python build/verify_commander.py          # 커맨더 회귀 (외 verify_*.py 5종)
cd frontend; npm run build                            # 타입체크+번들
```
