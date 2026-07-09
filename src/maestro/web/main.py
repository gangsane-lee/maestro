"""MAESTRO Web — FastAPI 앱 진입점."""

from __future__ import annotations

import asyncio
import sys
import time
from contextlib import asynccontextmanager
from pathlib import Path

# Windows 한국어 로케일에서 sys.stdout/stderr 기본 인코딩이 cp949라
# emoji 등 비-BMP 문자가 들어오면 structlog의 print()에서 UnicodeEncodeError가 발생.
# UTF-8로 강제 + errors='replace'로 안전 변환.
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, OSError):
        pass

import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from starlette.middleware.gzip import GZipMiddleware

from ..core import config
from ..core.claude import ClaudeClient
from ..core.storage import MissionStorage
from ..core.telemetry import configure_structlog
from ..migrations.runner import run_pending
from .routes import admin as admin_route
from .routes import agents as agents_route
from .routes import missions as missions_route
from .routes import news as news_route
from .routes import quotes as quotes_route
from .routes import schedules as schedules_route
from .routes import stats as stats_route
from .routes import system as system_route
from .routes import usage as usage_route
from .routes import portfolio as portfolio_route
from .routes import assets as assets_route
from .routes import market as market_route
from .routes import study as study_route
from .routes import notifications as notifications_route
from .routes import users as users_route
from ..core.kis_client import KISClient
from ..core.toss_client import TossClient
from ..core.broker import BrokerClient


@asynccontextmanager
async def _lifespan(app: FastAPI):
    # 마스터 설정(config/master.env) 로드 — DB·LLM API 등 모든 연결 정보의 단일 소스
    config.load()

    # Telemetry — mission_id/trace_id 자동 부착 (contextvars 기반)
    configure_structlog()

    workspace = config.workspace_dir()
    workspace.mkdir(parents=True, exist_ok=True)
    data_dir = config.data_dir()
    data_dir.mkdir(parents=True, exist_ok=True)
    db_path = config.db_path(data_dir)

    client = ClaudeClient()
    # 증권 데이터: 토스증권 우선 + 한투(KIS) 폴백. KIS 인스턴스는 시장 수급
    # 라우트(/api/market)와 공유해 토큰 발급을 1회로 합친다.
    kis = KISClient()
    toss = TossClient()
    broker = BrokerClient(toss, kis)
    storage = MissionStorage(db_path)
    try:
        await storage.initialize()
        applied = await run_pending(db_path)
        if applied:
            print(f"[migrations] applied versions: {applied}", file=sys.stderr)
        # 직전 크래시/강제종료로 중단된 고아 draft 미션 정리 (시작 시점엔 실행 중 미션 없음)
        orphaned = await storage.fail_orphaned_drafts(time.time())
        if orphaned:
            print(f"[startup] 중단된 미션 {orphaned}건을 실패로 정리", file=sys.stderr)
    except Exception as exc:
        print(f"[경고] DB 초기화/마이그레이션 실패: {exc}", file=sys.stderr)

    # 라우터에 의존성 주입
    stats_route.mark_started()
    missions_route.init(storage, client, workspace)
    agents_route.init(client, workspace, storage)
    # 에이전트별 세부 설정 오버라이드(모델·max_turns) 영속값 로드 → 공유 상태에 적용
    try:
        import json as _json

        from ..core import agent_settings
        _raw = await storage.get_setting("agent_overrides")
        agent_settings.load(_json.loads(_raw) if _raw else {})
    except Exception as exc:
        print(f"[경고] 에이전트 오버라이드 로드 실패: {exc}", file=sys.stderr)
    # 비활성 에이전트 목록 영속값 로드 → 라우팅 강제(parser/dag가 general 폴백)
    try:
        import json as _json2

        from ..core import agent_disable
        _draw = await storage.get_setting("disabled_agents")
        agent_disable.load(_json2.loads(_draw) if _draw else [])
    except Exception as exc:
        print(f"[경고] 비활성 에이전트 로드 실패: {exc}", file=sys.stderr)
    stats_route.init(storage)
    usage_route.init(storage)
    schedules_route.init(storage)
    news_route.init(storage)
    # 뉴스 봇 시드 (최초 1회): news_bots가 비어 있으면 .env TELEGRAM_NEWS_BOT_TOKEN을
    # SAN/RIM(이후 BOT3…) 봇으로 등록. 이후엔 admin이 단일 소스(토큰 커밋 회피).
    try:
        if not await storage.list_news_bots():
            _raw = config.telegram_news_bot_token()
            _default_chat = config.telegram_notify_chat_id()
            if not _default_chat:
                _allowed = config.telegram_allowed_users()
                _default_chat = str(_allowed[0]) if _allowed else ""
            _names = ["SAN", "RIM"]
            _i = 0
            for _part in _raw.replace(";", ",").split(","):
                _part = _part.strip()
                if not _part:
                    continue
                _tok, _sep, _chat = _part.rpartition("@")
                _token = _tok.strip() if _sep else _part
                _chat_id = _chat.strip() if _sep else _default_chat
                await storage.create_news_bot(
                    _names[_i] if _i < len(_names) else f"BOT{_i + 1}",
                    _token, _chat_id, note="",
                )
                _i += 1
            if _i:
                print(f"[startup] news_bots 시드 완료: {_i}개", file=sys.stderr)
    except Exception as exc:
        print(f"[경고] 뉴스 봇 시드 실패: {exc}", file=sys.stderr)
    quotes_route.init(storage)
    admin_route.init(storage)
    try:
        await admin_route.ensure_default(storage)
    except Exception as exc:
        print(f"[경고] 관리 비밀번호 시드 실패: {exc}", file=sys.stderr)
    portfolio_route.init(storage, broker)
    assets_route.init(storage)
    market_route.init(storage, broker, kis)
    study_route.init(storage)
    notifications_route.init(storage)
    users_route.init(storage)

    # 계정 사용량 1회 예열 — 프로그램을 열자마자 세션 한도가 신선한 값으로 표시되도록
    # (실패해도 무해 — fetch_account_usage가 자체적으로 실패 응답을 캐시)
    from ..core.claude_usage import fetch_account_usage
    asyncio.create_task(fetch_account_usage())

    # 예약 미션 스케줄러 — 30초 폴링 백그라운드 태스크
    from .scheduler import scheduler_loop
    scheduler_task = asyncio.create_task(scheduler_loop(storage))

    # 텔레그램 봇 — TELEGRAM_BOT_TOKEN이 있으면 같은 프로세스에서 백그라운드 폴링.
    # 별도 콘솔 창 없이 동작하며, 봇 기동 실패가 웹 서버를 막지 않는다.
    telegram_app = None
    try:
        from ..telegram.bot import start_bot
        telegram_app = await start_bot()
        if telegram_app:
            print("[telegram] bot polling started (background)", file=sys.stderr)
    except Exception as exc:
        print(f"[경고] 텔레그램 봇 시작 실패 (웹 서버는 계속 동작): {exc}", file=sys.stderr)

    # 메모리북 전용 봇 (TELEGRAM_MEMORYBOOK_BOT_TOKEN) — 입력→분석→저장/철회/원복
    memorybook_app = None
    try:
        from ..telegram.memorybook_bot import start_bot as _mb_start
        memorybook_app = await _mb_start()
        if memorybook_app:
            print("[telegram] memorybook bot polling started (background)", file=sys.stderr)
    except Exception as exc:
        print(f"[경고] 메모리북 봇 시작 실패 (웹 서버는 계속 동작): {exc}", file=sys.stderr)

    yield

    scheduler_task.cancel()
    try:
        await scheduler_task
    except (asyncio.CancelledError, Exception):
        pass
    try:
        from ..telegram.bot import stop_bot as _stop
        await _stop(telegram_app)
    except Exception:
        pass
    try:
        from ..telegram.memorybook_bot import stop_bot as _mb_stop
        await _mb_stop(memorybook_app)
    except Exception:
        pass
    # 공유 HTTP 커넥션 정리 (미정리 시 종료 경고 로그만 남지만 깔끔하게)
    try:
        from ..core import news as _news_core
        from ..core import toss_quotes as _toss_quotes
        await kis.aclose()
        await toss.aclose()
        await _toss_quotes.aclose()
        await _news_core.close_session()
        await portfolio_route.close_http_session()
    except Exception:
        pass
    await storage.close()


app = FastAPI(title="MAESTRO Web API", version="0.1.0", lifespan=_lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:8000",
        "http://127.0.0.1:8000",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# JS 번들·API JSON 압축 — Tailscale 모바일 첫 로드 전송량 약 4.4MB → ~1.2MB.
# compresslevel 6: 기본값 9는 CPU 대비 축소율 이득이 미미. WS에는 적용되지 않음.
app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=6)

# 캐시 정책 3분기 — SPA 라우트는 no-cache(새 빌드 즉시 반영), 해시 파일명 에셋은
# 1년 immutable(재방문 시 재검증 왕복 제거), dx 테마 CSS는 비해시 경로라 1일.
@app.middleware("http")
async def _cache_policy(request, call_next):
    response = await call_next(request)
    path = request.url.path
    if path.startswith("/assets/"):
        # 404까지 장기 캐시되지 않게 성공 응답에만 부착
        if response.status_code == 200:
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    elif path.startswith("/dx/"):
        if response.status_code == 200:
            response.headers["Cache-Control"] = "public, max-age=86400"
    elif "." not in path.rsplit("/", 1)[-1]:  # /, /portfolio 등 SPA 라우트
        response.headers["Cache-Control"] = "no-cache"
    return response


app.include_router(missions_route.router)
app.include_router(agents_route.router)
app.include_router(stats_route.router)
app.include_router(usage_route.router)
app.include_router(schedules_route.router)
app.include_router(news_route.router)
app.include_router(quotes_route.router)
app.include_router(portfolio_route.router)
app.include_router(assets_route.router)
app.include_router(market_route.router)
app.include_router(study_route.router)
app.include_router(notifications_route.router)
app.include_router(system_route.router)
app.include_router(admin_route.router)
app.include_router(users_route.router)

# WebSocket 라우터는 missions.py에 포함됨
# /ws/missions/{id} → missions_route.router 내 websocket 핸들러

# 프로덕션: React 빌드 정적 서빙 + SPA fallback (frontend/dist 존재할 때만)
# StaticFiles(html=True)만으로는 /portfolio 같은 클라이언트 라우트 직접 진입/F5가
# 404가 되므로, 파일이 아니면 index.html을 돌려준다.
_FRONTEND_DIST = Path(__file__).parents[3] / "frontend" / "dist"
if _FRONTEND_DIST.is_dir():
    from fastapi.responses import FileResponse

    app.mount("/assets", StaticFiles(directory=str(_FRONTEND_DIST / "assets")), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def _spa(full_path: str):
        if full_path.startswith("api/"):
            from fastapi import HTTPException as _HE
            raise _HE(status_code=404)
        candidate = (_FRONTEND_DIST / full_path).resolve()
        # 경로 탈출 방지 + 실제 파일이면 그대로 서빙
        if candidate.is_file() and str(candidate).startswith(str(_FRONTEND_DIST)):
            return FileResponse(candidate)
        return FileResponse(_FRONTEND_DIST / "index.html")


def run() -> None:
    """Poetry script 진입점: maestro-web"""
    import argparse

    parser = argparse.ArgumentParser(description="MAESTRO Web Server")
    # 로컬 전용 기본값 — /api/system/open-path 등 로컬 연동 라우트가 있으므로
    # 외부 노출이 필요하면 --host 0.0.0.0을 명시적으로 지정한다.
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--reload", action="store_true", default=False)
    args = parser.parse_args()

    uvicorn.run(
        "maestro.web.main:app",
        host=args.host,
        port=args.port,
        reload=args.reload,
    )


if __name__ == "__main__":
    run()
