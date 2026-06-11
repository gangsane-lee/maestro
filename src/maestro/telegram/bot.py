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

logger = logging.getLogger(__name__)

CONTEXT_TTL_HOURS = 48.0          # 대화 맥락 보관 기간 (2일)
CONTEXT_MAX_ENTRIES = 16          # 미션에 주입할 최대 맥락 항목 수
CONTEXT_MAX_CHARS = 3500          # 미션에 주입할 맥락 총 길이 제한

TELEGRAM_MAX_LEN = 4096           # Telegram Bot API 메시지 최대 길이
_CHUNK_PREFIX_RESERVE = 15        # [99/99]\n prefix 최대 길이 예약 (split_message에서 사용)
CHUNK_THROTTLE_SEC = 0.3          # 연속 청크 전송 간격 (초)

# ── HTTP / 미션 대기 타임아웃 ────────────────────────────────────────────────
# aiohttp 기본 total=300s(5분)이 Claude Code 같은 장시간 작업에서 연결을 끊음.
# 아래 값으로 세션 전체 타임아웃을 제거하고, WS 루프에 별도 deadline을 둔다.
MISSION_MAX_WAIT_SEC: int = 3600  # 미션 완료 최대 대기: 1시간
HTTP_CONNECT_TIMEOUT_SEC: int = 30  # 초기 TCP/HTTP 연결 타임아웃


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
    """
    chunks = split_message(text)
    for i, chunk in enumerate(chunks):
        if i > 0:
            await asyncio.sleep(CHUNK_THROTTLE_SEC)
        await bot.send_message(
            chat_id=chat_id,
            text=chunk,
            parse_mode=parse_mode,
            disable_web_page_preview=True,
        )


def _data_dir() -> Path:
    return Path(os.environ.get("DATA_DIR", "./data")).resolve()


def _base_url() -> str:
    return os.getenv("MAESTRO_URL", "http://127.0.0.1:8000").rstrip("/")


def _allowed_users() -> set[int]:
    """TELEGRAM_ALLOWED_USERS=123,456 — 비어 있으면 모두 허용."""
    raw = os.getenv("TELEGRAM_ALLOWED_USERS", "")
    out: set[int] = set()
    for part in raw.replace(";", ",").split(","):
        part = part.strip()
        if part.isdigit():
            out.add(int(part))
    return out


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
        try:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            self._path.write_text(
                json.dumps(self._data, ensure_ascii=False), "utf-8"
            )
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
            self._save()

    async def history(self, chat_id: int) -> list[dict]:
        async with self._lock:
            self._prune()
            return list(self._data.get(str(chat_id), []))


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
        "명령어:\n"
        "• /reset — 대화 맥락 초기화",
        parse_mode="Markdown",
    )


async def cmd_reset(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    store: ContextStore = context.application.bot_data["store"]
    async with store._lock:
        store._data.pop(str(update.message.chat_id), None)
        store._save()
    await update.message.reply_text("🧹 대화 맥락을 초기화했습니다.")


def _authorized(update: Update, context: ContextTypes.DEFAULT_TYPE) -> bool:
    allowed: set[int] = context.application.bot_data.get("allowed_users", set())
    if not allowed:
        return True
    user = update.effective_user
    return user is not None and user.id in allowed


async def handle_mission(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    if not _authorized(update, context):
        await update.message.reply_text("⛔ 허용되지 않은 사용자입니다.")
        return

    mission = (update.message.text or "").strip()
    if not mission:
        return

    base_url = context.application.bot_data["base_url"]
    store: ContextStore = context.application.bot_data["store"]
    chat_id = update.message.chat_id
    ws_base = base_url.replace("https://", "wss://").replace("http://", "ws://")

    # 2일 맥락 주입
    history = await store.history(chat_id)
    mission_text = build_mission_with_context(history, mission)
    await store.add(chat_id, "user", mission)

    status_msg = await update.message.reply_text("⟳ 연결 중...")
    lines: list[str] = [f"📌 {mission[:120]}", ""]
    last_edit = asyncio.get_event_loop().time()
    final_summary: str | None = None
    mission_success = False

    async def flush(force: bool = False) -> None:
        nonlocal last_edit
        now = asyncio.get_event_loop().time()
        if force or now - last_edit >= 2.0:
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
                json={"mission": mission_text, "source": "telegram"},
                headers={"Content-Type": "application/json"},
            ) as resp:
                if resp.status != 200:
                    body = await resp.text()
                    await status_msg.edit_text(f"❌ 미션 시작 실패 (HTTP {resp.status})\n{body[:200]}")
                    return
                data = await resp.json()
                mission_id = data["mission_id"]

            # 2. WebSocket 스트리밍 — 진행 상황을 메시지 수정으로 표시
            # deadline: MISSION_MAX_WAIT_SEC(1시간) 초과 시 루프 탈출
            _deadline = asyncio.get_event_loop().time() + MISSION_MAX_WAIT_SEC
            async with session.ws_connect(f"{ws_base}/api/missions/{mission_id}/ws") as ws:
                async for raw in ws:
                    if asyncio.get_event_loop().time() > _deadline:
                        lines.append(
                            f"\n⏱ 대기 시간 초과 ({MISSION_MAX_WAIT_SEC // 60}분) — "
                            "결과는 MAESTRO UI에서 확인하세요."
                        )
                        await flush(force=True)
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

        # 3. 완료 후 전체 결과를 별도 메시지로 전송 (4096자 초과 시 자동 분할)
        if final_summary:
            bot = context.application.bot
            header = "✅ 결과\n\n" if mission_success else "❌ 실패 결과\n\n"
            await send_telegram_chunks(bot, chat_id, header + final_summary)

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
    app = Application.builder().token(token).build()
    app.bot_data["base_url"] = base_url
    app.bot_data["store"] = ContextStore(_data_dir() / "telegram_context.json")
    app.bot_data["allowed_users"] = _allowed_users()
    app.add_handler(CommandHandler("start", cmd_start))
    app.add_handler(CommandHandler("reset", cmd_reset))
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, handle_mission))
    return app


# ── 백엔드 프로세스 내 백그라운드 실행 (web/main.py lifespan에서 호출) ──────

async def start_bot() -> Application | None:
    """TELEGRAM_BOT_TOKEN이 설정돼 있으면 현재 이벤트 루프에서 폴링 시작.

    반환된 Application을 stop_bot()에 넘겨 종료한다. 토큰 없으면 None (봇 비활성).
    """
    token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
    if not token:
        logger.info("telegram bot disabled (no TELEGRAM_BOT_TOKEN)")
        return None

    app = create_application(token, _base_url())
    await app.initialize()
    await app.start()
    await app.updater.start_polling(drop_pending_updates=True)
    allowed = app.bot_data["allowed_users"]
    logger.info(
        "telegram bot polling started (allowed_users=%s)",
        "any" if not allowed else len(allowed),
    )
    return app


async def stop_bot(app: Application | None) -> None:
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
    token = (token or os.getenv("TELEGRAM_BOT_TOKEN", "")).strip()
    if not token:
        return False
    if chat_id is None:
        raw = os.getenv("TELEGRAM_NOTIFY_CHAT_ID", "").strip()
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
    from dotenv import load_dotenv
    load_dotenv()

    token = os.getenv("TELEGRAM_BOT_TOKEN", "")
    if not token:
        raise RuntimeError(
            "TELEGRAM_BOT_TOKEN 환경변수를 설정하세요.\n"
            "BotFather에서 봇 생성 후 토큰을 .env에 추가하면 됩니다."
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
    app.run_polling(drop_pending_updates=True)
