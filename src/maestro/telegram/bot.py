"""텔레그램 봇 — MAESTRO 미션 브리지.

- 메시지를 받으면 최근 2일치 대화 맥락을 붙여 MAESTRO 미션으로 실행 (`source=telegram`)
- 진행 상황은 한 메시지를 계속 수정하며 표시, 완료 시 요약 리턴 (기존 형식 유지)
- 대화 기록은 `{DATA_DIR}/telegram_context.json`에 채팅별로 보관, 48시간 지난 항목은 자동 삭제
- 실행 방식 2가지:
  1. maestro-web 프로세스 안에서 백그라운드 폴링 (web/main.py lifespan이 start_bot 호출 — 기본)
  2. 독립 프로세스: `poetry run maestro-telegram`
- 긴 메시지(4096자 초과)는 split_message()로 분할 후 연속 전송 (Telegram Bot API 제한 준수)
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from pathlib import Path

import aiohttp
from telegram import Update
from telegram.ext import Application, CommandHandler, ContextTypes, MessageHandler, filters
from telegram.request import HTTPXRequest

from ..core import config

logger = logging.getLogger(__name__)

CONTEXT_TTL_HOURS = 48.0          # 대화 맥락 보관 기간 (2일)
CONTEXT_MAX_ENTRIES = 16          # 미션에 주입할 최대 맥락 항목 수
CONTEXT_MAX_CHARS = 3500          # 미션에 주입할 맥락 총 길이 제한

TELEGRAM_MAX_LEN = 4096           # Telegram Bot API 메시지 최대 길이
_CHUNK_PREFIX_RESERVE = 15        # [99/99]\n prefix 최대 길이 예약 (split_message에서 사용)
CHUNK_THROTTLE_SEC = 0.3          # 연속 청크 전송 간격 (초)
RESULT_MAX_CHARS = 24_000         # 결과 전문 전송 상한 (~6청크) — 초과분은 리포트 안내로 대체

# ── HTTP / 미션 대기 타임아웃 ────────────────────────────────────────────────
# aiohttp 기본 total=300s(5분)이 Claude Code 같은 장시간 작업에서 연결을 끊음.
# 아래 값으로 세션 전체 타임아웃을 제거하고, WS 루프에 별도 deadline을 둔다.
MISSION_MAX_WAIT_SEC: int = 7200  # 미션 완료 최대 대기: 2시간
HTTP_CONNECT_TIMEOUT_SEC: int = 30  # 초기 TCP/HTTP 연결 타임아웃
POLL_TIMEOUT_SEC: int = 50        # getUpdates long-poll 유지 시간 — 재연결 빈도 최소화


# ── 메시지 분할 유틸 ──────────────────────────────────────────────────────────

def split_message(text: str, max_len: int = TELEGRAM_MAX_LEN) -> list[str]:
    """긴 텍스트를 텔레그램 제한에 맞게 분할한다.

    분할 우선순위:
    1. 빈 줄(단락 경계 ``\\n\\n``) — 마크다운 구조 최대 보존
    2. 줄바꿈(``\\n``) — 그래도 단위가 클 때
    3. 공백 — 단어 경계
    4. 강제 자름 — 마지막 수단

    코드블록(```) 중간에서 자르는 경우 현재 청크에 닫는 ``` 를 추가하고
    다음 청크 앞에 여는 ``` 를 추가해 마크다운 렌더링이 깨지지 않도록 한다.

    청크가 2개 이상이면 각 청크 앞에 ``[n/total]`` prefix를 붙인다.
    prefix 오버플로 방지: 멀티청크는 chunk_max = max_len - _CHUNK_PREFIX_RESERVE 로 분할해
    prefix 추가 후에도 max_len(4096)을 넘지 않도록 보장한다.
    """
    if len(text) <= max_len:
        return [text]

    # 멀티청크: "[n/total]\n" prefix(최대 _CHUNK_PREFIX_RESERVE 자) + 코드블록 마크(```\n = 4자) 공간을 미리 예약
    # chunk_max는 content만의 최대값이고, prefix + content + code_mark <= max_len을 보장
    chunk_max = max_len - _CHUNK_PREFIX_RESERVE - 8

    chunks: list[str] = []
    remaining = text

    while remaining:
        if len(remaining) <= chunk_max:
            chunks.append(remaining)
            break

        # 코드블록 내부 여부 추적 (``` 홀수 번 등장 시 열린 상태)
        window = remaining[:chunk_max]
        in_code_block = window.count("```") % 2 == 1

        # 분할 지점 탐색: 빈 줄 > 줄바꿈 > 공백 > 강제
        cut = _find_cut(window, chunk_max)

        chunk = remaining[:cut].rstrip()

        # 코드블록 중간에서 잘렸으면 닫는 ``` 추가
        if in_code_block:
            chunk += "\n```"

        chunks.append(chunk)
        tail = remaining[cut:].lstrip("\n")

        # 다음 청크에서 코드블록을 다시 열어야 할 때
        if in_code_block and tail:
            tail = "```\n" + tail

        remaining = tail

    # 2개 이상이면 [n/total] prefix — prefix 포함해도 max_len 이내임이 보장됨
    total = len(chunks)
    if total >= 2:
        chunks = [f"[{i + 1}/{total}]\n{c}" for i, c in enumerate(chunks)]

    return chunks


def _find_cut(window: str, max_len: int) -> int:
    """window 안에서 최적 분할 지점(인덱스)을 반환한다."""
    # 단락 경계 — 빈 줄
    pos = window.rfind("\n\n")
    if pos > max_len // 4:          # 너무 앞쪽 자름은 비효율적이므로 25% 이후만 허용
        return pos + 2              # 빈 줄 이후부터 다음 청크 시작

    # 줄바꿈
    pos = window.rfind("\n")
    if pos > max_len // 4:
        return pos + 1

    # 공백
    pos = window.rfind(" ")
    if pos > max_len // 4:
        return pos + 1

    # 강제 자름
    return max_len


async def send_telegram_chunks(
    bot,  # telegram.Bot instance
    chat_id: int,
    text: str,
    *,
    parse_mode: str | None = None,
) -> None:
    """텍스트를 청크로 분할해 텔레그램에 순차 전송한다.

    2개 이상 청크면 CHUNK_THROTTLE_SEC 간격을 두어 연속 전송 throttle을 적용한다.
    Telegram flood control(RetryAfter)에 걸리면 지정 시간만큼 대기 후 그 청크를
    1회 재전송한다 — 미처리 시 결과 뒷부분이 통째로 유실된다.
    """
    from telegram.error import RetryAfter

    chunks = split_message(text)
    for i, chunk in enumerate(chunks):
        if i > 0:
            await asyncio.sleep(CHUNK_THROTTLE_SEC)
        try:
            await bot.send_message(
                chat_id=chat_id,
                text=chunk,
                parse_mode=parse_mode,
                disable_web_page_preview=True,
            )
        except RetryAfter as exc:
            wait = min(float(exc.retry_after) + 0.5, 60.0)
            logger.warning("telegram_flood_control: retry in %.1fs (chunk %d/%d)",
                           wait, i + 1, len(chunks))
            await asyncio.sleep(wait)
            await bot.send_message(
                chat_id=chat_id,
                text=chunk,
                parse_mode=parse_mode,
                disable_web_page_preview=True,
            )


def _data_dir() -> Path:
    return config.data_dir()


def _base_url() -> str:
    return config.maestro_url()


def _allowed_users() -> set[int]:
    """TELEGRAM_ALLOWED_USERS=123,456 — 비어 있으면 모두 허용."""
    return set(config.telegram_allowed_users())


# ── 대화 맥락 저장소 (2일 보관) ──────────────────────────────────────────────

class ContextStore:
    """채팅별 대화 기록 — JSON 파일 영속, TTL 기반 prune."""

    def __init__(self, path: Path, ttl_hours: float = CONTEXT_TTL_HOURS) -> None:
        self._path = path
        self._ttl_sec = ttl_hours * 3600
        self._lock = asyncio.Lock()
        self._data: dict[str, list[dict]] = {}
        self._load()

    def _load(self) -> None:
        try:
            self._data = json.loads(self._path.read_text("utf-8"))
        except (OSError, json.JSONDecodeError):
            self._data = {}

    def _save(self) -> None:
        # 임시 파일에 쓴 뒤 os.replace(원자적 교체) — 저장 도중 프로세스가 죽어도
        # 기존 파일이 파손되지 않는다(파손 시 _load가 {}로 리셋해 맥락 전체 소실).
        try:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self._path.with_suffix(".json.tmp")
            tmp.write_text(json.dumps(self._data, ensure_ascii=False), "utf-8")
            os.replace(tmp, self._path)
        except OSError as exc:
            logger.warning("telegram_context_save_failed: %s", exc)

    def _prune(self) -> None:
        cutoff = time.time() - self._ttl_sec
        for chat_id in list(self._data):
            kept = [e for e in self._data[chat_id] if e.get("ts", 0) >= cutoff]
            if kept:
                self._data[chat_id] = kept
            else:
                del self._data[chat_id]

    async def add(self, chat_id: int, role: str, text: str) -> None:
        async with self._lock:
            self._prune()
            self._data.setdefault(str(chat_id), []).append(
                {"ts": time.time(), "role": role, "text": text[:2000]}
            )
            await asyncio.to_thread(self._save)

    async def history(self, chat_id: int) -> list[dict]:
        async with self._lock:
            self._prune()
            return list(self._data.get(str(chat_id), []))

    async def clear(self, chat_id: int) -> None:
        """해당 채팅의 대화 맥락 삭제 후 저장 (/reset)."""
        async with self._lock:
            self._data.pop(str(chat_id), None)
            await asyncio.to_thread(self._save)


def build_mission_with_context(history: list[dict], mission: str) -> str:
    """최근 2일 대화 맥락을 미션 텍스트 앞에 주입 (웹 탭 컨텍스트와 동일 패턴)."""
    if not history:
        return mission

    entries = history[-CONTEXT_MAX_ENTRIES:]
    lines: list[str] = ["=== 텔레그램 이전 대화 맥락 (최근 2일) ===\n"]
    total = 0
    body: list[str] = []
    # 최신 항목 우선으로 길이 제한을 채우고, 출력은 시간순으로.
    for e in reversed(entries):
        label = "요청" if e["role"] == "user" else "결과 요약"
        piece = f"[{label}] {e['text'][:600]}"
        if total + len(piece) > CONTEXT_MAX_CHARS:
            break
        body.append(piece)
        total += len(piece)
    lines.extend(reversed(body))
    lines.append("\n=== 현재 요청 ===\n")
    return "\n".join(lines) + mission


def _compose_final_text(detail: dict, summary: str | None) -> str:
    """미션 상세(JSON)에서 텔레그램으로 보낼 결과 전문을 구성한다.

    - 성공 결과 1개: 그 본문 전체 (요약 대신 — 요약은 600자에서 잘릴 수 있음)
    - 성공 결과 여러 개: 요약 + 최종 산출물(마지막 성공 결과) 본문
    - 성공 결과 없음: 마지막 결과 본문(실패 원인 확인용) 또는 요약
    상한 RESULT_MAX_CHARS 초과분은 리포트 파일 안내로 대체.
    """
    summary = (summary or "").strip()
    results = detail.get("results") or []
    ok = [r for r in results if r.get("success") and (r.get("content") or "").strip()]

    if not ok:
        last = next(
            (r for r in reversed(results) if (r.get("content") or "").strip()), None
        )
        body = (last["content"].strip() if last else "") or summary
    elif len(ok) == 1:
        body = ok[-1]["content"].strip()
    else:
        final_output = ok[-1]["content"].strip()
        body = (
            f"{summary}\n\n━━ 최종 산출물 ({ok[-1].get('agent', '?')}) ━━\n\n{final_output}"
            if summary else final_output
        )

    if len(body) > RESULT_MAX_CHARS:
        body = (
            body[:RESULT_MAX_CHARS]
            + "\n\n…(이하 생략 — 전체 결과는 MAESTRO 히스토리 또는 workspace/missions 리포트 참조)"
        )
    return body or summary


# ── 이벤트 → 텍스트 변환 (기존 표시 형식 유지) ───────────────────────────────

def _fmt(event: dict) -> str | None:
    t = event.get("type")
    if t == "parsing":
        return "⟳ 미션 분석 중..."
    if t == "graph":
        return f"📋 {event.get('phases')}단계 · {event.get('total_tasks')}개 에이전트"
    if t == "phase_start":
        return f"\n── Phase {event.get('phase', 0) + 1} {'─'*18}"
    if t == "agent_start":
        return f"  ▶ {event.get('agent')}"
    if t == "agent_done":
        ok = event.get("success")
        ms = event.get("duration_ms", 0)
        return f"  {'✓' if ok else '✗'} {event.get('agent')}  {ms/1000:.1f}s"
    if t == "mission_done":
        # 요약은 진행 메시지에 포함하지 않고 별도 메시지로 분할 전송 (handle_mission 참고)
        return "\n✅ 완료" if event.get("success") else "\n❌ 실패"
    if t == "risk_retry":
        return f"\n↺ 전략 재시도: {str(event.get('reason', ''))[:80]}"
    if t == "replanned":
        return f"\n↺ 계획 재조정 (Phase {event.get('phase')})"
    if t == "report_saved":
        return f"💾 {event.get('path', '')}"
    if t == "cancelled":
        return "\n🚫 취소됨"
    if t == "error":
        return f"\n❌ 오류: {event.get('message', '')}"
    return None


# ── 핸들러 ───────────────────────────────────────────────────────────────────

async def cmd_start(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    await update.message.reply_text(
        "🤖 *MAESTRO Bot*\n\n"
        "메시지를 보내면 MAESTRO 에이전트들이 처리합니다.\n"
        "최근 2일의 대화 맥락을 기억합니다.\n\n"
        "예시:\n"
        "• `React 투두 앱 만들어줘`\n"
        "• `RSI 전략 백테스트 해줘`\n"
        "• `방금 만든 앱에 다크모드 추가해줘`\n\n"
        "🖼 *이미지 지원*:\n"
        "• 사진+캡션 → 캡션을 명령으로 즉시 실행\n"
        "• 사진만 먼저 → 이어서 보내는 텍스트와 함께 처리 (여러 장 가능)\n\n"
        "명령어:\n"
        "• /reset — 대화 맥락 초기화",
        parse_mode="Markdown",
    )


async def cmd_reset(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    store: ContextStore = context.application.bot_data["store"]
    await store.clear(update.message.chat_id)
    await update.message.reply_text("🧹 대화 맥락을 초기화했습니다.")


def _authorized(update: Update, context: ContextTypes.DEFAULT_TYPE) -> bool:
    allowed: set[int] = context.application.bot_data.get("allowed_users", set())
    if not allowed:
        return True
    user = update.effective_user
    return user is not None and user.id in allowed


# ── 이미지 첨부 지원 ─────────────────────────────────────────────────────────
# 사진/이미지 문서를 받으면 workspace/telegram_uploads/에 저장하고, 미션 텍스트에
# 파일 경로 + "Read 도구로 확인" 지시를 붙인다 — claude 에이전트의 Read 도구는
# 이미지를 직접 볼 수 있어 별도 비전 API 없이 멀티모달 처리가 된다.
# 캡션이 있으면 즉시 실행, 없으면 보관했다가 다음 텍스트 명령에 합류(30분 TTL).

IMAGE_PENDING_TTL_SEC = 1800
UPLOADS_KEEP_HOURS = 48.0


# 프로젝트 루트 — WORKSPACE_DIR이 상대경로("./workspace")여도 프로세스 cwd와
# 무관하게 항상 maestro/ 기준으로 풀리도록 고정 (cwd가 다른 인스턴스에서
# 업로드 파일이 엉뚱한 곳에 떨어지던 문제 방지)
_PROJECT_ROOT = Path(__file__).resolve().parents[3]


def _uploads_dir() -> Path:
    base = config.workspace_dir(base=_PROJECT_ROOT)
    d = base / "telegram_uploads"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _prune_uploads(d: Path) -> None:
    cutoff = time.time() - UPLOADS_KEEP_HOURS * 3600
    for f in d.glob("*"):
        try:
            if f.is_file() and f.stat().st_mtime < cutoff:
                f.unlink()
        except OSError:
            pass


def build_mission_with_images(text: str, image_paths: list[str]) -> str:
    """미션 텍스트 앞에 첨부 이미지 블록을 붙인다 (에이전트가 Read로 열도록 지시)."""
    if not image_paths:
        return text
    lines = ["[첨부 이미지 — 작업 시작 시 반드시 Read 도구로 각 파일을 열어 내용을 확인할 것]"]
    lines += [f"- {p}" for p in image_paths]
    return "\n".join(lines) + "\n\n" + text


def _take_pending_images(context: ContextTypes.DEFAULT_TYPE, chat_id: int) -> list[str]:
    """대기 중인 이미지 경로를 꺼내고(TTL 적용) 비운다."""
    store: dict = context.application.bot_data.setdefault("pending_images", {})
    now = time.time()
    items = store.pop(chat_id, [])
    return [p for p, ts in items if now - ts < IMAGE_PENDING_TTL_SEC]


async def handle_image(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    """사진/이미지 문서 수신 → 저장 → 캡션 있으면 즉시 미션 실행, 없으면 대기."""
    if not _authorized(update, context):
        await update.message.reply_text("⛔ 허용되지 않은 사용자입니다.")
        return
    msg = update.message

    file_obj = None
    ext = ".jpg"
    if msg.photo:
        file_obj = await msg.photo[-1].get_file()  # 최고 해상도
    elif msg.document and (msg.document.mime_type or "").startswith("image/"):
        file_obj = await msg.document.get_file()
        name = msg.document.file_name or ""
        ext = Path(name).suffix or "." + msg.document.mime_type.split("/")[-1]
    if file_obj is None:
        return

    uploads = await asyncio.to_thread(_uploads_dir)
    await asyncio.to_thread(_prune_uploads, uploads)
    path = uploads / f"{msg.chat_id}_{int(time.time() * 1000)}{ext}"
    await file_obj.download_to_drive(custom_path=str(path))
    _stat = await asyncio.to_thread(path.stat)
    logger.info("telegram_image_saved: %s (%d bytes)", path.name, _stat.st_size)

    caption = (msg.caption or "").strip()
    if caption:
        images = _take_pending_images(context, msg.chat_id) + [str(path)]
        await _run_mission(update, context, caption, images)
    else:
        pend: dict = context.application.bot_data.setdefault("pending_images", {})
        pend.setdefault(msg.chat_id, []).append((str(path), time.time()))
        n = len(pend[msg.chat_id])
        await msg.reply_text(
            f"🖼 이미지 {n}장 대기 중 — 작업 내용을 텍스트로 보내면 함께 처리합니다. (30분 내)"
        )


async def handle_mission(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    if not _authorized(update, context):
        await update.message.reply_text("⛔ 허용되지 않은 사용자입니다.")
        return

    mission = (update.message.text or "").strip()
    if not mission:
        return

    # 직전에 받아둔 이미지가 있으면 이번 명령에 첨부
    images = _take_pending_images(context, update.message.chat_id)
    await _run_mission(update, context, mission, images)


async def _run_mission(
    update: Update,
    context: ContextTypes.DEFAULT_TYPE,
    mission: str,
    images: list[str] | None = None,
) -> None:
    # display/맥락 저장용 원본 텍스트는 보존하고, 실행 미션에만 이미지 블록 부착
    display = mission
    context_note = mission if not images else f"{mission} (이미지 {len(images)}장 첨부)"
    if images:
        mission = build_mission_with_images(mission, images)

    base_url = context.application.bot_data["base_url"]
    store: ContextStore = context.application.bot_data["store"]
    chat_id = update.message.chat_id
    ws_base = base_url.replace("https://", "wss://").replace("http://", "ws://")

    # 2일 맥락 주입
    history = await store.history(chat_id)
    mission_text = build_mission_with_context(history, mission)
    await store.add(chat_id, "user", context_note)

    status_msg = await update.message.reply_text("⟳ 연결 중...")
    lines: list[str] = [f"📌 {display[:120]}" + (f" 🖼×{len(images)}" if images else ""), ""]
    last_edit = asyncio.get_event_loop().time()
    final_summary: str | None = None
    final_text: str | None = None
    db_id: int | None = None
    mission_success = False

    async def flush(force: bool = False) -> None:
        nonlocal last_edit
        now = asyncio.get_event_loop().time()
        if force or now - last_edit >= 1.5:
            # 진행 상황 메시지는 단일 edit_text로 유지 (폴링 UI 특성상 분할 불가).
            # 4096자를 초과하면 맨 뒤 4096자만 표시 — 앞부분은 최종 요약에서 확인.
            text = "\n".join(lines)
            text = text[-TELEGRAM_MAX_LEN:] if len(text) > TELEGRAM_MAX_LEN else text
            try:
                await status_msg.edit_text(text)
            except Exception:
                pass
            last_edit = now

    # aiohttp 기본 total=300s 차단 — 세션 전체 타임아웃 제거, 연결만 30초 제한.
    # WS 루프 deadline(MISSION_MAX_WAIT_SEC)이 실질적인 상한선 역할을 한다.
    _session_timeout = aiohttp.ClientTimeout(
        total=None,                          # 전체 세션 타임아웃 제거 (기본 5분 차단)
        connect=HTTP_CONNECT_TIMEOUT_SEC,    # TCP 연결 확립: 30초
        sock_connect=HTTP_CONNECT_TIMEOUT_SEC,
        sock_read=None,                      # WS 프레임 수신 타임아웃 없음
    )

    try:
        async with aiohttp.ClientSession(timeout=_session_timeout) as session:
            # 1. 미션 시작 (source=telegram → 히스토리 탭에서 구분 표시)
            async with session.post(
                f"{base_url}/api/missions",
                # mission=맥락 주입본(실행용), display_mission=원본 입력(히스토리 임무 컬럼용).
                # context_note(이미지 첨부 접미사 포함)는 맥락 store 전용 — 히스토리엔 순수 원본만.
                json={"mission": mission_text, "display_mission": display, "source": "telegram"},
                headers={"Content-Type": "application/json"},
            ) as resp:
                if resp.status != 200:
                    body = await resp.text()
                    await status_msg.edit_text(f"❌ 미션 시작 실패 (HTTP {resp.status})\n{body[:200]}")
                    return
                data = await resp.json()
                mission_id = data["mission_id"]
                db_id = data.get("db_id")

            # 2. WebSocket 스트리밍 — 진행 상황을 메시지 수정으로 표시
            # sock_read=None이라 프레임이 안 오면 async for가 무한 대기하고 deadline이
            # 검사되지 않는다(서버 무응답/절전 등 half-open 연결에서 핸들러가 영구 대기)
            # → scheduler.py와 동일하게 receive를 남은 deadline으로 감싸 상한을 강제한다.
            _deadline = asyncio.get_event_loop().time() + MISSION_MAX_WAIT_SEC
            async with session.ws_connect(
                f"{ws_base}/api/missions/{mission_id}/ws", heartbeat=30.0
            ) as ws:
                while True:
                    remaining = _deadline - asyncio.get_event_loop().time()
                    if remaining <= 0:
                        lines.append(
                            f"\n⏱ 대기 시간 초과 ({MISSION_MAX_WAIT_SEC // 60}분) — "
                            "결과는 MAESTRO UI에서 확인하세요."
                        )
                        await flush(force=True)
                        break
                    try:
                        raw = await asyncio.wait_for(ws.receive(), timeout=remaining)
                    except asyncio.TimeoutError:
                        lines.append(
                            f"\n⏱ 대기 시간 초과 ({MISSION_MAX_WAIT_SEC // 60}분) — "
                            "결과는 MAESTRO UI에서 확인하세요."
                        )
                        await flush(force=True)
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
                    event: dict = json.loads(raw.data)
                    line = _fmt(event)
                    if line:
                        lines.append(line)

                    if event.get("type") == "mission_done":
                        mission_success = bool(event.get("success"))
                        final_summary = (event.get("summary") or "").strip()

                    is_final = event.get("type") in ("mission_done", "cancelled", "error")
                    await flush(force=is_final)
                    if is_final:
                        break

            # 3. 결과 전문 조회 — mission_done의 summary는 웹 UI용 짧은 요약이라
            #    여기서 끊기면 텔레그램에서 내용이 잘려 보인다. 미션 상세에서
            #    실제 에이전트 결과 본문을 가져와 전문을 전송한다.
            final_text = final_summary
            if db_id:
                try:
                    async with session.get(f"{base_url}/api/missions/{db_id}") as dresp:
                        if dresp.status == 200:
                            final_text = _compose_final_text(await dresp.json(), final_summary)
                except Exception as exc:
                    logger.warning("telegram_detail_fetch_failed: %s", exc)

        # 4. 완료 후 전체 결과를 별도 메시지로 전송 (4096자 초과 시 자동 분할)
        if final_text:
            bot = context.application.bot
            header = "✅ 결과\n\n" if mission_success else "❌ 실패 결과\n\n"
            await send_telegram_chunks(bot, chat_id, header + final_text)

        # 4. 결과를 대화 맥락에 저장 (다음 요청의 맥락으로 활용)
        if final_summary:
            ctx_prefix = "성공" if mission_success else "실패"
            await store.add(chat_id, "assistant", f"({ctx_prefix}) {final_summary[:800]}")

    except aiohttp.ClientConnectorError:
        await status_msg.edit_text(
            f"❌ MAESTRO 서버에 연결할 수 없습니다.\n"
            f"서버 주소: {base_url}\n"
            f"서버가 실행 중인지 확인하세요."
        )
    except Exception as exc:
        logger.exception("telegram_bot_error")
        try:
            await status_msg.edit_text(f"❌ 오류: {exc}")
        except Exception:
            pass


# ── Application 구성 ─────────────────────────────────────────────────────────

def create_application(token: str, base_url: str) -> Application:
    # 기본 HTTPXRequest는 커넥션 풀 1개 — 진행 표시 edit + 청크 전송 + 수신이
    # 한 커넥션을 두고 직렬화되어 응답이 느려진다. 송신용 풀을 8개로 분리하고,
    # getUpdates는 long-poll 전용 요청 객체(풀 1 + 넉넉한 read_timeout)를 쓴다.
    send_request = HTTPXRequest(
        connection_pool_size=8,
        connect_timeout=10.0, read_timeout=20.0, write_timeout=20.0, pool_timeout=5.0,
    )
    poll_request = HTTPXRequest(
        connection_pool_size=1,
        connect_timeout=10.0, read_timeout=POLL_TIMEOUT_SEC + 15, write_timeout=20.0,
    )
    app = (
        Application.builder()
        .token(token)
        .request(send_request)
        .get_updates_request(poll_request)
        # 미션 1건이 도는 동안에도 다음 메시지를 즉시 처리 (기본은 순차라
        # 장시간 미션 중 봇이 무응답처럼 보였음)
        .concurrent_updates(True)
        .build()
    )
    app.bot_data["base_url"] = base_url
    app.bot_data["store"] = ContextStore(_data_dir() / "telegram_context.json")
    app.bot_data["allowed_users"] = _allowed_users()
    app.add_handler(CommandHandler("start", cmd_start))
    app.add_handler(CommandHandler("reset", cmd_reset))
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, handle_mission))
    app.add_handler(MessageHandler(filters.PHOTO | filters.Document.IMAGE, handle_image))
    return app


# ── 백엔드 프로세스 내 백그라운드 실행 (web/main.py lifespan에서 호출) ──────

_polling_active: bool = False


def is_polling() -> bool:
    """봇 폴링 동작 여부 — /api/stats/health용."""
    return _polling_active


async def start_bot() -> Application | None:
    """TELEGRAM_BOT_TOKEN이 설정돼 있으면 현재 이벤트 루프에서 폴링 시작.

    반환된 Application을 stop_bot()에 넘겨 종료한다. 토큰 없으면 None (봇 비활성).
    """
    token = config.telegram_bot_token()
    if not token:
        logger.info("telegram bot disabled (no TELEGRAM_BOT_TOKEN)")
        return None

    app = create_application(token, _base_url())
    await app.initialize()
    await app.start()
    await app.updater.start_polling(drop_pending_updates=True, timeout=POLL_TIMEOUT_SEC)
    global _polling_active
    _polling_active = True
    allowed = app.bot_data["allowed_users"]
    logger.info(
        "telegram bot polling started (allowed_users=%s)",
        "any" if not allowed else len(allowed),
    )
    return app


async def stop_bot(app: Application | None) -> None:
    global _polling_active
    _polling_active = False
    if app is None:
        return
    try:
        if app.updater and app.updater.running:
            await app.updater.stop()
        await app.stop()
        await app.shutdown()
    except Exception as exc:
        logger.warning("telegram bot shutdown error: %s", exc)


# ── 단발 알림 (스케줄러 등 폴링 외 경로에서 사용) ───────────────────────────

async def send_notification(
    text: str,
    chat_id: int | None = None,
    *,
    token: str | None = None,
    parse_mode: str | None = None,
) -> bool:
    """봇 폴링과 무관하게 텔레그램 메시지 1건 전송.

    token 미지정 시 기본 소통용 봇(TELEGRAM_BOT_TOKEN) 사용 — 뉴스 브리핑 등은
    전용 봇 토큰을 넘겨 별도 채널로 분리할 수 있다.
    chat_id 미지정 시 TELEGRAM_NOTIFY_CHAT_ID → 허용 사용자 첫 번째 순으로 사용
    (DM 봇은 chat_id == user_id). 토큰/대상 없으면 False.
    """
    token = (token or "").strip() or config.telegram_bot_token()
    if not token:
        return False
    if chat_id is None:
        raw = config.telegram_notify_chat_id()
        if raw.lstrip("-").isdigit():
            chat_id = int(raw)
        else:
            allowed = sorted(_allowed_users())
            chat_id = allowed[0] if allowed else None
    if chat_id is None:
        return False
    try:
        from telegram import Bot
        bot = Bot(token)
        await send_telegram_chunks(bot, chat_id, text, parse_mode=parse_mode)
        return True
    except Exception as exc:
        logger.warning("telegram_notification_failed: %s", exc)
        return False


# ── 독립 프로세스 진입점 (poetry run maestro-telegram) ──────────────────────

def run() -> None:
    import sys

    # 마스터 설정(config/master.env) 로드 — 모든 연결 정보의 단일 소스
    config.load()

    # Windows 한국어 로케일에서 stdout이 파이프/리다이렉트되면 cp949 —
    # 아래 emoji print가 UnicodeEncodeError로 기동 즉시 죽는다 (web/main.py와 동일 처리).
    for _stream in (sys.stdout, sys.stderr):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, OSError):
            pass

    token = config.telegram_bot_token()
    if not token:
        raise RuntimeError(
            "TELEGRAM_BOT_TOKEN을 설정하세요.\n"
            "BotFather에서 봇 생성 후 토큰을 config/master.env에 추가하면 됩니다."
        )

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    )

    base_url = _base_url()
    app = create_application(token, base_url)
    print("🤖 MAESTRO Telegram Bot 시작됨 (독립 모드)")
    print(f"   서버: {base_url}")
    print("   Ctrl+C로 종료")
    app.run_polling(drop_pending_updates=True, timeout=POLL_TIMEOUT_SEC)
