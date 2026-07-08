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
import time
from datetime import datetime, timedelta

import aiohttp
import structlog

from ..core import config
from ..core.news import fetch_google_news, format_briefing_text
from ..core.storage import MissionStorage
from ..telegram.bot import _compose_final_text, send_notification

logger = structlog.get_logger()

_POLL_SEC = 30.0
_last_tick: float = 0.0

# 백그라운드 태스크 참조 보관 — 미보관 시 GC가 실행 중 태스크를 회수해
# 예외가 조용히 소멸할 수 있다(asyncio 알려진 함정). done 콜백에서 예외를 구조화 로깅.
_bg_tasks: set[asyncio.Task] = set()


def _spawn(coro, label: str) -> None:
    """fire-and-forget 백그라운드 태스크 spawn — 참조 보관 + 예외 로깅."""
    task = asyncio.create_task(coro)
    _bg_tasks.add(task)

    def _done(t: asyncio.Task) -> None:
        _bg_tasks.discard(t)
        if not t.cancelled() and t.exception() is not None:
            logger.error("scheduler_bg_task_failed", task=label, error=str(t.exception())[:200])

    task.add_done_callback(_done)


def scheduler_alive(max_age_sec: float = 90.0) -> bool:
    """스케줄러 루프가 최근에 돌았는지 — /api/stats/health용."""
    return _last_tick > 0 and (time.time() - _last_tick) < max_age_sec
_WS_TIMEOUT_SEC = 7200      # 예약 미션 1건 최대 대기: 2시간
_HTTP_CONNECT_TIMEOUT = 30  # 초기 TCP/HTTP 연결 타임아웃 (초)


def _base_url() -> str:
    return config.maestro_url()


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
                _start = await resp.json()
                mission_id = _start["mission_id"]
                db_id = _start.get("db_id")

            logger.info("schedule_mission_started", schedule=name, mission_id=mission_id)

            deadline = time.monotonic() + _WS_TIMEOUT_SEC
            async with session.ws_connect(f"{ws_base}/api/missions/{mission_id}/ws") as ws:
                # sock_read=None이라 프레임이 안 오면 async for가 무한 대기하고 deadline이
                # 검사되지 않는다 → receive를 남은 deadline으로 감싸 상한을 강제한다.
                while True:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        logger.warning("schedule_ws_deadline", schedule=name, mission_id=mission_id)
                        break
                    try:
                        raw = await asyncio.wait_for(ws.receive(), timeout=remaining)
                    except asyncio.TimeoutError:
                        logger.warning("schedule_ws_deadline", schedule=name, mission_id=mission_id)
                        break
                    if raw.type in (
                        aiohttp.WSMsgType.CLOSE,
                        aiohttp.WSMsgType.CLOSING,
                        aiohttp.WSMsgType.CLOSED,
                        aiohttp.WSMsgType.ERROR,
                    ):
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

            # summary는 웹 UI용 짧은 요약 — 텔레그램에는 미션 상세에서 결과 전문 사용
            if db_id:
                try:
                    async with session.get(f"{base_url}/api/missions/{db_id}") as dresp:
                        if dresp.status == 200:
                            summary = _compose_final_text(await dresp.json(), summary)
                except Exception as exc:
                    logger.warning("schedule_detail_fetch_failed", schedule=name, error=str(exc)[:120])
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

def _news_targets() -> list[tuple[str | None, int | None]]:
    """뉴스 브리핑 발송 대상 목록 [(token, chat_id), ...].

    TELEGRAM_NEWS_BOT_TOKEN에 쉼표(또는 세미콜론)로 여러 봇을 지정한다. 각 항목은
    'token' 또는 'token@chat_id' 형식 — chat_id를 붙이면 그 봇은 해당 chat으로
    전송한다(봇마다 수신 계정이 다를 때). 토큰 해시에는 '@'가 없으므로 마지막 '@'를
    기준으로 안전하게 분리한다. chat_id 생략 시 send_notification 기본 대상
    (TELEGRAM_NOTIFY_CHAT_ID → 허용 사용자 첫 번째)으로 폴백한다.
    비어 있으면 [(None, None)] → 기본 봇(TELEGRAM_BOT_TOKEN)으로 발송.
    """
    raw = config.telegram_news_bot_token()
    targets: list[tuple[str | None, int | None]] = []
    for part in raw.replace(";", ",").split(","):
        part = part.strip()
        if not part:
            continue
        token, sep, chat = part.rpartition("@")
        if sep:  # 'token@chat_id' 형식
            chat = chat.strip()
            chat_id = int(chat) if chat.lstrip("-").isdigit() else None
            targets.append((token.strip() or None, chat_id))
        else:    # '@' 없음 → part 전체가 토큰, chat은 기본값 폴백
            targets.append((part, None))
    return targets or [(None, None)]


def _resolve_chat_id(raw: str | None) -> int | None:
    """봇 레코드의 chat_id 문자열 → int. 빈값/비숫자면 None(send_notification 기본 폴백)."""
    s = str(raw or "").strip()
    return int(s) if s.lstrip("-").isdigit() else None


async def _news_send_targets(watch: dict, storage: MissionStorage) -> list[tuple[str | None, int | None]]:
    """워치 1건의 발송 대상 [(token, chat_id), …]을 결정한다.

    우선순위:
    1. DB news_bots — 활성 봇 중 watch['bot_ids']에 해당하는 것. bot_ids가 비어 있으면
       활성 봇 전체. (admin에서 봇을 관리하고 키워드마다 선택하는 기본 경로)
    2. DB에 봇이 하나도 없으면(시드 전/마이그레이션 직후) .env TELEGRAM_NEWS_BOT_TOKEN 폴백.
    """
    try:
        all_bots = await storage.list_news_bots()
    except Exception as exc:                       # 테이블 부재 등 — env 폴백
        logger.warning("news_bots_query_failed", error=str(exc)[:120])
        all_bots = []
    if all_bots:
        sel = {int(x) for x in (watch.get("bot_ids") or []) if str(x).lstrip("-").isdigit()}
        chosen = [b for b in all_bots if b.get("enabled") and (not sel or b["id"] in sel)]
        return [(b["token"], _resolve_chat_id(b.get("chat_id"))) for b in chosen]
    return _news_targets()  # .env 폴백


async def run_news_watch(watch: dict, storage: MissionStorage) -> list[dict]:
    """키워드 뉴스 TOP10 수집 → last_items 저장 → (옵션) 선택된 뉴스 봇(들)으로 발송.

    발송 대상은 admin에서 관리하는 news_bots 중 워치가 선택한 봇(bot_ids). 빈 선택이면
    활성 봇 전체로 보낸다. DB에 봇이 없으면 .env(TELEGRAM_NEWS_BOT_TOKEN)로 폴백한다.
    한 봇 전송이 실패해도 send_notification이 예외를 흡수하므로 나머지 봇 전송은 계속된다.
    본문은 HTML(제목 + LINK 하이퍼링크).
    """
    limit = max(1, min(10, int(watch.get("limit_count") or 10)))
    items = await fetch_google_news(watch["keyword"], limit=limit)
    await storage.update_news_watch(watch["id"], {"last_items": items, "last_run_at": time.time()})
    if items:
        await storage.notify("news", f"뉴스 브리핑 · {watch['keyword']}",
                             f"{len(items)}건 수집 완료", ref=f"watch:{watch['id']}")
    if watch.get("notify_telegram") and items:
        text = format_briefing_text(watch["keyword"], items)
        for token, chat_id in await _news_send_targets(watch, storage):
            await send_notification(text, chat_id=chat_id, token=token, parse_mode="HTML")
    return items


_snap_done_date: str | None = None      # 증권 스냅샷 가드 (프로세스 내 중복 발화 방지)
_nw_snap_done_date: str | None = None    # 자산(순자산) 스냅샷 가드


async def _get_cfg(storage: MissionStorage, time_key: str, every_key: str) -> tuple[str, int]:
    """자동 스냅샷 설정 (시각 HH:MM, 주기 일). 오류 시 기본 00:00 / 매일(1)."""
    try:
        raw = await storage.get_setting(time_key)
        snap_time = raw if raw else "00:00"
    except Exception:
        snap_time = "00:00"
    try:
        every_raw = await storage.get_setting(every_key)
        every = max(0, int(every_raw)) if every_raw is not None else 1
    except Exception:
        every = 1
    return snap_time, every


def _snapshot_due(last_date: str | None, now_dt: datetime, every_days: int) -> bool:
    """마지막 스냅샷 이후 every_days일 이상 지났으면 True. 기록 없으면 즉시 True."""
    if not last_date:
        return True
    try:
        last = datetime.strptime(last_date, "%Y-%m-%d").date()
    except ValueError:
        return True
    return (now_dt.date() - last).days >= every_days


# ── 메모리칩(스터디북) 주간 다이제스트 ──────────────────────────────────────────
_digest_week: str | None = None  # 이번 프로세스에서 다이제스트 보낸 ISO 주


async def _send_study_digest(storage: MissionStorage) -> None:
    """지난 7일 새 노트 + 다가오는 14일 일정 요약을 텔레그램으로 발송."""
    now = time.time()
    week_ago = now - 7 * 86400
    try:
        new_n = await storage.count_study_entries_since(week_ago)
        recent = [e for e in await storage.list_study_entries()
                  if float(e.get("created_at") or 0) >= week_ago]
        recent.sort(key=lambda e: e.get("importance", 3), reverse=True)
        base = datetime.fromtimestamp(now)
        events = await storage.list_study_events(
            date_from=base.strftime("%Y-%m-%d"),
            date_to=(base + timedelta(days=14)).strftime("%Y-%m-%d"))
    except Exception as exc:
        logger.warning("study_digest_query_failed", error=str(exc)[:150])
        return
    if new_n == 0 and not events:
        return
    lines = ["🧠 메모리북 주간 다이제스트", f"이번 주 새 노트 {new_n}건"]
    for e in recent[:5]:
        tkr = f"[{e['ticker']}] " if e.get("ticker") else ""
        lines.append(f"· {tkr}{e.get('title', '')}")
    if events:
        lines.append("\n📅 다가오는 일정")
        for ev in events[:8]:
            lines.append(f"· {ev.get('event_date', '')} {ev.get('title', '')}")
    # 메모리북 전용 봇이 있으면 그 채널로, 없으면 기본 봇으로 발송
    mb_token = config.telegram_memorybook_bot_token() or None
    await send_notification("\n".join(lines), token=mb_token)


async def _take_securities_snapshot(storage: MissionStorage, date: str) -> None:
    """증권 기말자산·보유종목 스냅샷 (증권 일정)."""
    global _snap_done_date
    try:
        from .routes.portfolio import take_snapshot
        await take_snapshot(storage, date)
        await storage.notify("snapshot", "증권 스냅샷 저장", f"{date} 증권 기말자산·보유종목 기록 완료", ref=date)
        logger.info("securities_snapshot_saved", date=date)
    except Exception as exc:
        logger.warning("securities_snapshot_failed", date=date, error=str(exc)[:150])
        _snap_done_date = None  # 실패 시 다음 틱 재시도 허용


async def _take_networth_snapshot_job(storage: MissionStorage, date: str) -> None:
    """자산 순자산·개별 항목 스냅샷 (자산 일정, 증권과 분리)."""
    global _nw_snap_done_date
    try:
        from .routes.assets import take_networth_snapshot
        await take_networth_snapshot(storage, date)
        await storage.notify("snapshot", "자산 스냅샷 저장", f"{date} 순자산·자산항목 기록 완료", ref=date)
        logger.info("networth_snapshot_saved", date=date)
    except Exception as exc:
        logger.warning("networth_snapshot_failed", date=date, error=str(exc)[:150])
        _nw_snap_done_date = None  # 실패 시 다음 틱 재시도 허용


# ── 폴링 루프 ────────────────────────────────────────────────────────────────

async def scheduler_loop(storage: MissionStorage) -> None:
    """30초마다 due 스케줄 확인 → 실행 태스크 spawn + 다음 실행 시각 갱신.

    next_run_at을 먼저 갱신한 뒤 실행하므로 미션이 오래 걸려도 중복 트리거 없음.
    """
    global _last_tick
    logger.info("scheduler_started", poll_sec=_POLL_SEC)
    while True:
        try:
            now = time.time()
            _last_tick = now
            for sched in await storage.due_schedules(now):
                next_run = compute_next_run(sched["schedule_type"], sched["schedule_value"], after=now)
                await storage.update_schedule(
                    sched["id"], {"last_run_at": now, "next_run_at": next_run}
                )
                if next_run is None:
                    logger.warning("schedule_invalid_spec_disabled", schedule=sched["name"])
                    await storage.update_schedule(sched["id"], {"enabled": False})
                    continue  # 잘못된 스펙은 실행하지 않고 비활성화만
                _spawn(_run_scheduled(sched), f"run_scheduled:{sched['name']}")

            # 뉴스 브리핑 워치 — 지정 요일·시각에 키워드 TOP10 수집·발송
            for watch in await storage.due_news_watches(now):
                next_run = compute_next_news_run(watch["time"], watch.get("days"), after=now)
                await storage.update_news_watch(watch["id"], {"next_run_at": next_run})
                _spawn(run_news_watch(watch, storage), f"news_watch:{watch.get('keyword', '?')}")

            # 자동 스냅샷 — 증권·자산을 각각 독립 일정(시각·주기)으로 발화. 주기 0이면 끔.
            global _snap_done_date, _nw_snap_done_date
            _dt = datetime.fromtimestamp(now)
            today = _dt.strftime("%Y-%m-%d")
            hhmm = _dt.strftime("%H:%M")
            # 증권 (snapshot_time / snapshot_every_days)
            sec_time, sec_every = await _get_cfg(storage, "snapshot_time", "snapshot_every_days")
            if (sec_every >= 1 and _snap_done_date != today and hhmm >= sec_time
                    and _snapshot_due(await storage.latest_snapshot_date(), _dt, sec_every)):
                _snap_done_date = today
                _spawn(_take_securities_snapshot(storage, today), f"sec_snapshot:{today}")
            # 자산 순자산 (networth_snapshot_time / networth_snapshot_every_days)
            nw_time, nw_every = await _get_cfg(storage, "networth_snapshot_time", "networth_snapshot_every_days")
            if (nw_every >= 1 and _nw_snap_done_date != today and hhmm >= nw_time
                    and _snapshot_due(await storage.latest_networth_snapshot_date(), _dt, nw_every)):
                _nw_snap_done_date = today
                _spawn(_take_networth_snapshot_job(storage, today), f"nw_snapshot:{today}")

            # 메모리칩 주간 다이제스트 — 매주 월요일 08:00 이후 첫 틱에 1회 발송.
            global _digest_week
            _iso = _dt.isocalendar()
            week_key = f"{_iso[0]}-W{_iso[1]:02d}"
            if (_digest_week != week_key and _dt.weekday() == 0
                    and _dt.strftime("%H:%M") >= "08:00"):
                _digest_week = week_key
                _spawn(_send_study_digest(storage), f"study_digest:{week_key}")
        except asyncio.CancelledError:
            logger.info("scheduler_stopped")
            raise
        except Exception as exc:
            logger.error("scheduler_loop_error", error=str(exc)[:200])
        await asyncio.sleep(_POLL_SEC)


__all__ = ["scheduler_loop", "compute_next_run", "compute_next_news_run", "run_news_watch"]
