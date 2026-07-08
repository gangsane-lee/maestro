"""메모리북 전용 텔레그램 봇 — 입력 → 분석 → 저장/철회/원복.

기존 소통용 봇(미션 실행)과 분리된 별도 봇(@thismine_memorybook_bot).
사용자가 텍스트(또는 이미지)를 보내면 메모리북 분석 에이전트로 분해·분류해 미리보기를
보여주고, 인라인 버튼으로 [저장]/[철회]를 결정한다. 저장 후엔 [원복] 버튼으로 되돌릴 수 있다.
모든 처리는 MAESTRO HTTP API(/api/study/*)를 통해 수행 — 웹과 동일 경로/로직.
"""

from __future__ import annotations

import logging
import time

import aiohttp
from telegram import InlineKeyboardButton, InlineKeyboardMarkup, Update
from telegram.ext import (
    Application,
    CallbackQueryHandler,
    CommandHandler,
    ContextTypes,
    MessageHandler,
    filters,
)
from telegram.request import HTTPXRequest

from ..core import config
from .bot import _allowed_users, _base_url

logger = logging.getLogger(__name__)

_ANALYZE_TIMEOUT = aiohttp.ClientTimeout(total=180, connect=30, sock_read=None)
_PENDING_TTL = 1800  # 미리보기 보관 30분
KIND_LABEL = {"event": "📅", "ticker": "🏢", "sector": "🏭", "concept": "💡"}
_BOOK = "기본"  # 텔레그램 입력이 저장될 탭(book)


def _authorized(update: Update) -> bool:
    allowed = _allowed_users()
    if not allowed:
        return True
    u = update.effective_user
    return u is not None and u.id in allowed


def _fmt_preview(entries: list[dict]) -> str:
    lines = [f"📋 분석 결과 — {len(entries)}개 항목"]
    for e in entries[:12]:
        ic = KIND_LABEL.get(e.get("kind", ""), "·")
        tkr = f"[{e['ticker']}] " if e.get("ticker") else ""
        dt = f" ({e['event_date']})" if e.get("event_date") else ""
        lines.append(f"{ic} {tkr}{e.get('title', '')}{dt}")
    lines.append("\n저장할까요?")
    return "\n".join(lines)


def _prune(pending: dict) -> None:
    now = time.time()
    for k in [k for k, v in pending.items() if now - v.get("ts", 0) > _PENDING_TTL]:
        pending.pop(k, None)


async def _post_json(path: str, payload: dict) -> tuple[int, dict]:
    """백엔드 POST. 연결 실패/타임아웃도 (0, {detail}) 튜플로 흡수 —
    예외가 핸들러를 죽이면 '분석 중…' 메시지가 영구 스테일로 남는다."""
    try:
        async with aiohttp.ClientSession(timeout=_ANALYZE_TIMEOUT) as s:
            async with s.post(f"{_base_url()}{path}", json=payload) as r:
                try:
                    return r.status, await r.json()
                except Exception:
                    return r.status, {}
    except Exception as exc:
        logger.warning("memorybook post failed (%s): %s", path, exc)
        return 0, {"detail": "MAESTRO 서버에 연결할 수 없습니다 — 서버 상태를 확인하세요."}


async def _upload_image(file_bytes: bytes, filename: str) -> str | None:
    fd = aiohttp.FormData()
    fd.add_field("file", file_bytes, filename=filename or "photo.jpg", content_type="image/jpeg")
    try:
        async with aiohttp.ClientSession(timeout=_ANALYZE_TIMEOUT) as s:
            async with s.post(f"{_base_url()}/api/study/upload-image", data=fd) as r:
                if r.status == 200:
                    return (await r.json()).get("path")
    except Exception as exc:
        logger.warning("memorybook image upload failed: %s", exc)
    return None


async def cmd_start(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    await update.message.reply_text(
        "🧠 *메모리북 봇*\n\n생각·찌라시·실적·아이디어를 보내면 분석해서 미리보기를 드립니다.\n"
        "버튼으로 [저장]하면 메모리북에 쌓이고, [철회]하면 버립니다. 저장 후 [원복]도 가능합니다.\n"
        "📷 이미지(찌라시·차트 캡처)도 보낼 수 있어요.",
        parse_mode="Markdown",
    )


async def handle_text(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    if not _authorized(update):
        await update.message.reply_text("⛔ 허용되지 않은 사용자입니다.")
        return
    text = (update.message.text or "").strip()
    if not text:
        return
    await _analyze_and_preview(update, context, text, [])


async def handle_photo(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    if not _authorized(update):
        await update.message.reply_text("⛔ 허용되지 않은 사용자입니다.")
        return
    msg = update.message
    f = None
    if msg.photo:
        f = await msg.photo[-1].get_file()
    elif msg.document and (msg.document.mime_type or "").startswith("image/"):
        f = await msg.document.get_file()
    if f is None:
        return
    ba = await f.download_as_bytearray()
    path = await _upload_image(bytes(ba), "photo.jpg")
    if not path:
        await msg.reply_text("❌ 이미지 업로드 실패")
        return
    await _analyze_and_preview(update, context, (msg.caption or "").strip(), [path])


async def _analyze_and_preview(update: Update, context: ContextTypes.DEFAULT_TYPE,
                               text: str, image_paths: list[str]) -> None:
    status = await update.message.reply_text("🔎 분석 중… (최대 1분)")
    code, data = await _post_json("/api/study/analyze", {"raw_text": text, "image_paths": image_paths})
    if code != 200:
        await status.edit_text(f"❌ 분석 실패: {data.get('detail', code)}")
        return
    entries = data.get("entries", [])
    if not entries:
        await status.edit_text("분석 결과가 비어 있습니다. 더 구체적으로 적어 보세요.")
        return
    pending: dict = context.application.bot_data.setdefault("pending", {})
    _prune(pending)
    pid = str(int(time.time() * 1000))
    pending[pid] = {"raw_text": text, "entries": entries, "ts": time.time()}
    kb = InlineKeyboardMarkup([[
        InlineKeyboardButton("✅ 저장", callback_data=f"save:{pid}"),
        InlineKeyboardButton("❌ 철회", callback_data=f"drop:{pid}"),
    ]])
    await status.edit_text(_fmt_preview(entries), reply_markup=kb)


async def on_callback(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    q = update.callback_query
    await q.answer()
    action, _, arg = (q.data or "").partition(":")
    pending: dict = context.application.bot_data.setdefault("pending", {})

    if action == "drop":
        pending.pop(arg, None)
        await q.edit_message_text("❌ 철회됨 — 저장하지 않았습니다.")
        return

    if action == "save":
        item = pending.get(arg)
        if not item:
            await q.edit_message_text("⌛ 만료된 미리보기입니다. 다시 보내 주세요.")
            return
        code, data = await _post_json("/api/study/notes", {
            "raw_text": item["raw_text"], "entries": item["entries"], "book": _BOOK})
        if code != 200:
            # pending을 지우지 않는다 — 서버 복구 후 [저장] 재시도 가능(분석 데이터 유실 방지)
            try:
                await q.edit_message_text(
                    f"❌ 저장 실패: {data.get('detail', code)}\n다시 [저장]을 눌러 재시도할 수 있습니다.",
                    reply_markup=q.message.reply_markup if q.message else None)
            except Exception:
                pass  # 연속 실패로 동일 내용 edit 시 'message is not modified' — 무해
            return
        pending.pop(arg, None)  # 성공 시에만 제거
        note_id = data.get("note_id")
        kb = (InlineKeyboardMarkup([[InlineKeyboardButton(
            "↩️ 원복(삭제)", callback_data=f"revert:{note_id}")]])
            if note_id else None)  # note_id 없으면 'revert:None' 버튼(항상 실패)을 만들지 않음
        await q.edit_message_text(f"📖 메모리북에 반영됨 — {data.get('count', 0)}개 항목", reply_markup=kb)
        return

    if action == "revert":
        code, data = await _post_json(f"/api/study/revisions/{arg}/revert", {})
        if code != 200:
            await q.edit_message_text(f"❌ 원복 실패: {data.get('detail', code)}")
            return
        await q.edit_message_text(f"↩️ 원복됨 — {data.get('deleted', 0)}개 항목 삭제")
        return


def create_application(token: str) -> Application:
    send_request = HTTPXRequest(connection_pool_size=8, connect_timeout=10.0, read_timeout=20.0, write_timeout=20.0, pool_timeout=5.0)
    poll_request = HTTPXRequest(connection_pool_size=1, connect_timeout=10.0, read_timeout=65.0, write_timeout=20.0)
    app = (
        Application.builder().token(token)
        .request(send_request).get_updates_request(poll_request)
        .concurrent_updates(True).build()
    )
    app.bot_data["pending"] = {}
    app.add_handler(CommandHandler("start", cmd_start))
    app.add_handler(CallbackQueryHandler(on_callback))
    app.add_handler(MessageHandler(filters.PHOTO | filters.Document.IMAGE, handle_photo))
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, handle_text))
    return app


_polling_active = False


def is_polling() -> bool:
    return _polling_active


async def start_bot() -> Application | None:
    """TELEGRAM_MEMORYBOOK_BOT_TOKEN이 있으면 폴링 시작. 없으면 None."""
    token = config.telegram_memorybook_bot_token()
    if not token:
        logger.info("memorybook telegram bot disabled (no token)")
        return None
    # 메인 봇과 같은 토큰이면 동일 봇 2중 폴링 → Telegram 409 Conflict 무한 반복.
    if token == config.telegram_bot_token():
        logger.warning("memorybook bot token == main bot token; skipping (avoid getUpdates conflict)")
        return None
    app = create_application(token)
    await app.initialize()
    await app.start()
    await app.updater.start_polling(drop_pending_updates=True, timeout=50)
    global _polling_active
    _polling_active = True
    logger.info("memorybook telegram bot polling started")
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
        logger.warning("memorybook bot shutdown error: %s", exc)


__all__ = ["start_bot", "stop_bot", "is_polling"]
