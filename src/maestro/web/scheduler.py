"""예약 미션 스케줄러 — scheduled_missions 테이블 폴링 → 미션 자동 실행.

- maestro-web lifespan에서 백그라운드 태스크로 동작 (30초 폴링)
- 실행 경로는 자기 자신의 HTTP API(POST /api/missions, source='schedule') —
  웹/텔레그램과 동일한 파이프라인(semaphore·trace·프로젝트 메모리)을 그대로 탄다
- 완료 시 notify_telegram이 켜진 스케줄은 텔레그램으로 결과 요약 전송
- cron 표현식 대신 단순 3종 스케줄 (외부 의존성 없음):
    daily    {"time": "08:00"}
    weekly   {"dow": 0..6 (월=0), "time": "08:00"}
    interval {"minutes": 60}
"""

from __future__ import annotations

import asyncio
import json
import os
import time
from datetime import datetime, timedelta

import aiohttp
import structlog

from ..core.news import fetch_google_news, format_briefing_text
from ..core.storage import MissionStorage
from ..telegram.bot import send_notification

logger = structlog.get_logger()

_POLL_SEC = 30.0
_WS_TIMEOUT_SEC = 3600      # 예약 미션 1건 최대 대기: 1시간
_HTTP_CONNECT_TIMEOUT = 30  # 초기 TCP/HTTP 연결 타임아웃 (초)


def _base_url() -> str:
    return os.getenv("MAESTRO_URL", "http://127.0.0.1:8000").rstrip("/")


# ── 다음 실행 시각 계산 ──────────────────────────────────────────────────────

def compute_next_run(schedule_type: str, value: dict, after: float | None = None) -> float | None:
    """after(기본 now) 이후의 다음 실행 시각(epoch sec). 잘못된 스펙이면 None."""
    base = datetime.fromtimestamp(after if after is not None else time.time())
    try:
        if schedule_type == "interval":
            minutes = max(1, int(value["minutes"]))
            return (base + timedelta(minutes=minutes)).timestamp()

        hh, mm = map(int, str(value.get("time", "09:00")).split(":"))
        candidate = base.replace(hour=hh, minute=mm, second=0, microsecond=0)

        if schedule_type == "daily":
            if candidate <= base:
                candidate += timedelta(days=1)
            return candidate.timestamp()

        if schedule_type == "weekly":
            dow = int(value.get("dow", 0))  # 월=0 (Python weekday와 동일)
            ahead = (dow - candidate.weekday()) % 7
            candidate += timedelta(days=ahead)
            if candidate <= base:
                candidate += timedelta(days=7)
            return candidate.timestamp()
    except (KeyError, ValueError, TypeError):
        pass
    return None


def compute_next_news_run(
    time_str: str, days: list[int] | None, after: float | None = None
) -> float | None:
    """뉴스 워치 다음 실행 시각 — days(월=0..일=6) 중 가장 가까운 HH:MM.

    days가 비어 있으면 매일. 잘못된 입력이면 None.
    """
    base = datetime.fromtimestamp(after if after is not None else time.time())
    try:
        hh, mm = map(int, str(time_str).split(":"))
        allowed = {int(d) for d in (days or []) if 0 <= int(d) <= 6}
    except (ValueError, TypeError):
        return None
    candidate = base.replace(hour=hh, minute=mm, second=0, microsecond=0)
    for _ in range(8):  # 최대 일주일 + 1일 탐색
        if candidate > base and (not allowed or candidate.weekday() in allowed):
            return candidate.timestamp()
        candidate += timedelta(days=1)
    return None


# ── 1건 실행 ─────────────────────────────────────────────────────────────────

async def _run_scheduled(sched: dict) -> None:
    """미션 시작 → WS로 완료까지 추적 → 텔레그램 알림."""
    base_url = _base_url()
    ws_base = base_url.replace("https://", "wss://").replace("http://", "ws://")
    name = sched["name"]

    payload: dict = {"mission": sched["mission"], "source": "schedule"}
    if sched.get("working_dir"):
        payload["working_dir"] = sched["working_dir"]
    if sched.get("model"):
        payload["model_override"] = sched["model"]
    if sched.get("effort"):
        payload["effort"] = sched["effort"]

    # aiohttp 기본 total=300s 차단 — deadline 루프(_WS_TIMEOUT_SEC)가 실질 상한선.
    _session_timeout = aiohttp.ClientTimeout(
        total=None,                 # 전체 타임아웃 제거 (기본 5분 차단)
        connect=_HTTP_CONNECT_TIMEOUT,
        sock_connect=_HTTP_CONNECT_TIMEOUT,
        sock_read=None,             # WS 프레임 수신 타임아웃 없음
    )

    success = False
    summary = ""
    try:
        async with aiohttp.ClientSession(timeout=_session_timeout) as session:
            async with session.post(f"{base_url}/api/missions", json=payload) as resp:
                if resp.status != 200:
                    body = await resp.text()
                    logger.error("schedule_start_failed", schedule=name, status=resp.status, body=body[:200])
                    if sched.get("notify_telegram"):
                        await send_notification(f"⏰ [{name}] 예약 미션 시작 실패 (HTTP {resp.status})")
                    return
                mission_id = (await resp.json())["mission_id"]

            logger.info("schedule_mission_started", schedule=name, mission_id=mission_id)

            deadline = time.monotonic() + _WS_TIMEOUT_SEC
            async with session.ws_connect(f"{ws_base}/api/missions/{mission_id}/ws") as ws:
                async for raw in ws:
                    if time.monotonic() > deadline:
                        break
                    if raw.type != aiohttp.WSMsgType.TEXT:
                        continue
                    event = json.loads(raw.data)
                    t = event.get("type")
                    if t == "mission_done":
                        success = bool(event.get("success"))
                        summary = (event.get("summary") or "").strip()
                        break
                    if t in ("error", "cancelled"):
                        summary = str(event.get("message", t))
                        break
    except Exception as exc:
        logger.error("schedule_run_error", schedule=name, error=str(exc)[:200])
        summary = f"실행 오류: {exc}"

    if sched.get("notify_telegram"):
        status = "✅ 완료" if success else "❌ 실패"
        # [:1500] 제거 — send_notification → send_telegram_chunks가 4096자 기준 자동 분할
        text = f"⏰ 예약 미션 [{name}] {status}\n\n{summary}" if summary else f"⏰ 예약 미션 [{name}] {status}"
        await send_notification(text)
    logger.info("schedule_mission_finished", schedule=name, success=success)


# ── 뉴스 브리핑 1건 실행 ─────────────────────────────────────────────────────

async def run_news_watch(watch: dict, storage: MissionStorage) -> list[dict]:
    """키워드 뉴스 TOP10 수집 → last_items 저장 → (옵션) 뉴스 전용 봇으로 발송.

    뉴스는 소통용 봇과 분리된 전용 봇(TELEGRAM_NEWS_BOT_TOKEN)으로 전송 —
    미설정 시 기본 봇으로 폴백. 본문은 HTML(제목 + LINK 하이퍼링크).
    """
    limit = max(1, min(10, int(watch.get("limit_count") or 10)))
    items = await fetch_google_news(watch["keyword"], limit=limit)
    await storage.update_news_watch(watch["id"], {"last_items": items, "last_run_at": time.time()})
    if watch.get("notify_telegram") and items:
        news_token = os.getenv("TELEGRAM_NEWS_BOT_TOKEN", "").strip() or None
        await send_notification(
            format_briefing_text(watch["keyword"], items),
            token=news_token,
            parse_mode="HTML",
        )
    return items


# ── 폴링 루프 ────────────────────────────────────────────────────────────────

async def scheduler_loop(storage: MissionStorage) -> None:
    """30초마다 due 스케줄 확인 → 실행 태스크 spawn + 다음 실행 시각 갱신.

    next_run_at을 먼저 갱신한 뒤 실행하므로 미션이 오래 걸려도 중복 트리거 없음.
    """
    logger.info("scheduler_started", poll_sec=_POLL_SEC)
    while True:
        try:
            now = time.time()
            for sched in await storage.due_schedules(now):
                next_run = compute_next_run(sched["schedule_type"], sched["schedule_value"], after=now)
                await storage.update_schedule(
                    sched["id"], {"last_run_at": now, "next_run_at": next_run}
                )
                if next_run is None:
                    logger.warning("schedule_invalid_spec_disabled", schedule=sched["name"])
                    await storage.update_schedule(sched["id"], {"enabled": False})
                asyncio.create_task(_run_scheduled(sched))

            # 뉴스 브리핑 워치 — 지정 요일·시각에 키워드 TOP10 수집·발송
            for watch in await storage.due_news_watches(now):
                next_run = compute_next_news_run(watch["time"], watch.get("days"), after=now)
                await storage.update_news_watch(watch["id"], {"next_run_at": next_run})
                asyncio.create_task(run_news_watch(watch, storage))
        except asyncio.CancelledError:
            logger.info("scheduler_stopped")
            raise
        except Exception as exc:
            logger.error("scheduler_loop_error", error=str(exc)[:200])
        await asyncio.sleep(_POLL_SEC)


__all__ = ["scheduler_loop", "compute_next_run", "compute_next_news_run", "run_news_watch"]
