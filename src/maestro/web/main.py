"""MAESTRO Web — FastAPI 앱 진입점."""

from __future__ import annotations

import asyncio
import os
import sys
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
from ..core.kis_client import KISClient


@asynccontextmanager
async def _lifespan(app: FastAPI):
    from dotenv import load_dotenv
    load_dotenv()

    # Telemetry — mission_id/trace_id 자동 부착 (contextvars 기반)
    configure_structlog()

    workspace = Path(os.environ.get("WORKSPACE_DIR", "./workspace")).resolve()
    workspace.mkdir(parents=True, exist_ok=True)
    data_dir = Path(os.environ.get("DATA_DIR", "./data")).resolve()
    data_dir.mkdir(parents=True, exist_ok=True)

    client = ClaudeClient()
    kis = KISClient()
    storage = MissionStorage(data_dir / "missions.db")
    try:
        await storage.initialize()
        applied = await run_pending(data_dir / "missions.db")
        if applied:
            print(f"[migrations] applied versions: {applied}", file=sys.stderr)
    except Exception as exc:
        print(f"[경고] DB 초기화/마이그레이션 실패: {exc}", file=sys.stderr)

    # 라우터에 의존성 주입
    stats_route.mark_started()
    missions_route.init(storage, client, workspace)
    agents_route.init(client, workspace)
    stats_route.init(storage)
    usage_route.init(storage)
    schedules_route.init(storage)
    news_route.init(storage)
    quotes_route.init(storage)
    admin_route.init(storage)
    try:
        await admin_route.ensure_default(storage)
    except Exception as exc:
        print(f"[경고] 관리 비밀번호 시드 실패: {exc}", file=sys.stderr)
    portfolio_route.init(storage, kis)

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

# SPA 진입점(index.html)은 캐시 금지 — 새 빌드 배포 후 새로고침만으로 즉시 반영
# (에셋 파일은 해시 파일명이라 장기 캐시 무해)
@app.middleware("http")
async def _no_cache_index(request, call_next):
    response = await call_next(request)
    if "." not in request.url.path.rsplit("/", 1)[-1]:  # /, /portfolio 등 SPA 라우트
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
app.include_router(system_route.router)
app.include_router(admin_route.router)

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
