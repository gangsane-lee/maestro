"""뉴스 브리핑 엔드포인트 (/api/news) — 키워드 워치 CRUD + 즉시 수집."""

from __future__ import annotations

import asyncio
import json
import re
import time

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from ...core.news import fetch_google_news, fetch_google_topic
from ...core.storage import MissionStorage
from ...core.tickers import ticker_display
from ...telegram.bot import send_notification
from ..scheduler import compute_next_news_run, run_news_watch

# 속보 긴급도 가중 키워드 — 시장에 즉각 영향이 큰 단어일수록 상위 노출.
_URGENT_KW = (
    "속보", "긴급", "단독", "급등", "급락", "폭등", "폭락", "쇼크", "어닝", "실적",
    "감산", "증산", "리콜", "파산", "디폴트", "제재", "규제", "관세", "금리", "인하",
    "인상", "전쟁", "공격", "지진", "화재", "리포트", "상향", "하향", "목표주가",
    "인수", "합병", "M&A", "상장", "감자", "유상증자", "횡령", "수사", "압수수색",
)

router = APIRouter(prefix="/api/news", tags=["news"])

_storage: MissionStorage | None = None

_TIME_RE = re.compile(r"^([01]?\d|2[0-3]):[0-5]\d$")


def init(storage: MissionStorage) -> None:
    global _storage
    _storage = storage


def _require_storage() -> MissionStorage:
    if not _storage:
        raise HTTPException(status_code=503, detail="스토리지 미초기화")
    return _storage


class WatchCreate(BaseModel):
    keyword: str
    time: str = "08:00"           # 실행 시각 HH:MM
    days: list[int] = []          # 요일 [0..6] 월=0, 빈 배열 = 매일
    limit_count: int = 10         # 수집 기사 수 (1~10)
    notify_telegram: bool = True
    bot_ids: list[int] = []       # 발송 봇 id 목록, 빈 배열 = 활성 봇 전체


class WatchUpdate(BaseModel):
    keyword: str | None = None
    time: str | None = None
    days: list[int] | None = None
    limit_count: int | None = None
    enabled: bool | None = None
    notify_telegram: bool | None = None
    bot_ids: list[int] | None = None


class ReorderRequest(BaseModel):
    ids: list[int]   # 원하는 순서대로의 워치(키워드) id 목록


class BotCreate(BaseModel):
    name: str
    token: str
    chat_id: str = ""             # 빈값 = 허용 사용자 폴백
    note: str = ""
    enabled: bool = True


class BotUpdate(BaseModel):
    name: str | None = None
    token: str | None = None
    chat_id: str | None = None
    note: str | None = None
    enabled: bool | None = None


def _valid_days(days: list[int]) -> list[int]:
    return sorted({int(d) for d in days if 0 <= int(d) <= 6})


@router.get("/watches")
async def list_watches() -> list[dict]:
    return await _require_storage().list_news_watches()


@router.post("/watches")
async def create_watch(req: WatchCreate) -> dict:
    keyword = req.keyword.strip()
    if not keyword:
        raise HTTPException(status_code=400, detail="키워드를 입력하세요")
    if not _TIME_RE.match(req.time):
        raise HTTPException(status_code=400, detail="시간 형식은 HH:MM")
    storage = _require_storage()
    days = _valid_days(req.days)
    next_run = compute_next_news_run(req.time, days)
    wid = await storage.create_news_watch(
        keyword=keyword[:60], time_str=req.time,
        next_run_at=next_run or 0, notify_telegram=req.notify_telegram,
        days=days, limit_count=max(1, min(10, req.limit_count)),
        bot_ids=[int(b) for b in (req.bot_ids or [])],
    )
    watch = await storage.get_news_watch(wid)
    assert watch
    return watch


@router.patch("/watches/{watch_id}")
async def update_watch(watch_id: int, req: WatchUpdate) -> dict:
    storage = _require_storage()
    watch = await storage.get_news_watch(watch_id)
    if not watch:
        raise HTTPException(status_code=404, detail="워치 없음")

    fields = req.model_dump(exclude_unset=True)
    if "time" in fields and not _TIME_RE.match(fields["time"]):
        raise HTTPException(status_code=400, detail="시간 형식은 HH:MM")
    if "days" in fields:
        fields["days"] = _valid_days(fields["days"] or [])
    # 시간/요일/재활성화 변경 시 다음 실행 시각 재계산
    if "time" in fields or "days" in fields or fields.get("enabled"):
        fields["next_run_at"] = compute_next_news_run(
            fields.get("time", watch["time"]),
            fields.get("days", watch.get("days")),
        )
    if "keyword" in fields:
        fields["keyword"] = fields["keyword"].strip()[:60]
    if "limit_count" in fields:
        fields["limit_count"] = max(1, min(10, int(fields["limit_count"] or 10)))
    if "bot_ids" in fields:
        fields["bot_ids"] = [int(b) for b in (fields["bot_ids"] or [])]

    await storage.update_news_watch(watch_id, fields)
    updated = await storage.get_news_watch(watch_id)
    assert updated
    return updated


@router.delete("/watches/{watch_id}")
async def delete_watch(watch_id: int) -> dict:
    storage = _require_storage()
    if not await storage.get_news_watch(watch_id):
        raise HTTPException(status_code=404, detail="워치 없음")
    await storage.delete_news_watch(watch_id)
    return {"deleted": watch_id}


@router.post("/watches/reorder")
async def reorder_watches(req: ReorderRequest) -> dict:
    """키워드(워치) 표시 순서를 주어진 id 순서대로 재배치 (▲▼ 위/아래 이동)."""
    await _require_storage().reorder_news_watches([int(i) for i in req.ids])
    return {"ok": True, "count": len(req.ids)}


async def _run_watch_capped(w: dict, storage: MissionStorage, sem: asyncio.Semaphore) -> dict:
    """워치 1건 수집 — per-watch 에러 캡처 형식은 직렬 시절과 동일 (응답 스키마 불변)."""
    async with sem:
        try:
            items = await run_news_watch(w, storage)
            return {"id": w["id"], "keyword": w["keyword"], "count": len(items)}
        except Exception as exc:
            return {"id": w["id"], "keyword": w.get("keyword"), "count": 0, "error": str(exc)[:120]}


@router.post("/watches/fetch-all")
async def fetch_all_watches() -> dict:
    """등록된 모든 활성 워치를 즉시 일괄 수집 (저장 + 알림). 워치별 수집 건수 반환.

    워치당 RSS 수집(최대 15초)+텔레그램 발송이라 직렬이면 N배 대기 —
    Semaphore(4) 병렬로 단축. 4 이하 유지(텔레그램 chat당 ~1msg/s flood limit 보호).
    """
    storage = _require_storage()
    watches = [w for w in await storage.list_news_watches() if w.get("enabled")]
    sem = asyncio.Semaphore(4)
    results = list(await asyncio.gather(*(_run_watch_capped(w, storage, sem) for w in watches)))
    return {"ran": len(watches), "results": results}


@router.post("/watches/{watch_id}/fetch")
async def fetch_now(watch_id: int) -> dict:
    """즉시 수집 — 결과 저장 + (알림 켜져 있으면) 텔레그램 발송 + items 반환."""
    storage = _require_storage()
    watch = await storage.get_news_watch(watch_id)
    if not watch:
        raise HTTPException(status_code=404, detail="워치 없음")
    items = await run_news_watch(watch, storage)
    return {"keyword": watch["keyword"], "items": items}


@router.get("/preview")
async def preview(q: str, limit: int = 10) -> dict:
    """키워드 등록 전 미리보기 — 저장·알림 없이 수집만."""
    q = q.strip()
    if not q:
        raise HTTPException(status_code=400, detail="키워드를 입력하세요")
    items = await fetch_google_news(q, limit=min(limit, 20))
    return {"keyword": q, "items": items}


# ── 뉴스 봇 계정 (admin 관리) ─────────────────────────────────────────────────
# 뉴스 브리핑을 보낼 텔레그램 봇. 워치(키워드)가 bot_ids로 선택한다. 서버가 127.0.0.1
# 바인딩(로컬 전용)이라 토큰을 그대로 반환/편집한다(users password 평문과 동일 정책).

@router.get("/bots")
async def list_bots() -> list[dict]:
    return await _require_storage().list_news_bots()


@router.post("/bots")
async def create_bot(req: BotCreate) -> dict:
    name, token = req.name.strip(), req.token.strip()
    if not name or not token:
        raise HTTPException(status_code=400, detail="이름과 토큰은 필수입니다")
    storage = _require_storage()
    bid = await storage.create_news_bot(
        name=name[:40], token=token, chat_id=req.chat_id.strip(),
        note=req.note.strip()[:200], enabled=req.enabled,
    )
    bot = await storage.get_news_bot(bid)
    assert bot
    return bot


@router.patch("/bots/{bot_id}")
async def update_bot(bot_id: int, req: BotUpdate) -> dict:
    storage = _require_storage()
    if not await storage.get_news_bot(bot_id):
        raise HTTPException(status_code=404, detail="봇 없음")
    fields = req.model_dump(exclude_unset=True)
    if "name" in fields:
        fields["name"] = str(fields["name"]).strip()[:40]
        if not fields["name"]:
            raise HTTPException(status_code=400, detail="이름은 비울 수 없습니다")
    if "token" in fields:
        fields["token"] = str(fields["token"]).strip()
        if not fields["token"]:
            raise HTTPException(status_code=400, detail="토큰은 비울 수 없습니다")
    if "chat_id" in fields:
        fields["chat_id"] = str(fields["chat_id"]).strip()
    if "note" in fields:
        fields["note"] = str(fields["note"]).strip()[:200]
    await storage.update_news_bot(bot_id, fields)
    updated = await storage.get_news_bot(bot_id)
    assert updated
    return updated


@router.delete("/bots/{bot_id}")
async def delete_bot(bot_id: int) -> dict:
    storage = _require_storage()
    if not await storage.get_news_bot(bot_id):
        raise HTTPException(status_code=404, detail="봇 없음")
    await storage.delete_news_bot(bot_id)
    return {"deleted": bot_id}


@router.post("/bots/{bot_id}/test")
async def test_bot(bot_id: int) -> dict:
    """봇으로 테스트 메시지 1건 전송 — 토큰/대상 검증용(‘chat not found’ 등 즉시 확인).

    봇은 사용자가 먼저 /start 한 채팅에만 보낼 수 있어, 새 봇 등록 후 이 버튼으로
    수신 가능 여부를 점검한다.
    """
    storage = _require_storage()
    bot = await storage.get_news_bot(bot_id)
    if not bot:
        raise HTTPException(status_code=404, detail="봇 없음")
    chat = str(bot.get("chat_id") or "").strip()
    chat_id = int(chat) if chat.lstrip("-").isdigit() else None
    ok = await send_notification(
        f"✅ [{bot['name']}] MAESTRO 뉴스 봇 테스트 메시지입니다.",
        chat_id=chat_id, token=bot["token"],
    )
    if not ok:
        raise HTTPException(
            status_code=502,
            detail="전송 실패 — 토큰/대상 chat_id 확인. 해당 봇에 먼저 /start 했는지도 점검하세요.",
        )
    return {"ok": True, "chat_id": chat_id}


# ── 카테고리 뉴스 피드 (뉴스 탭) — 구글뉴스 토픽 + 내 보유/키워드 관련 ─────────────
# category → google news 토픽. breaking=속보(헤드라인 최신), related=내 관련(별도 처리)
_TOPIC_MAP = {"breaking": "headline", "headline": "headline",
              "economy": "business", "society": "nation", "world": "world"}
_feed_cache: dict[str, tuple[float, dict]] = {}

# 뉴스룸 커스텀 키워드 카테고리 — ADMIN에서 편집(app_settings 영속), 미설정 시 기본값.
# key가 카테고리 식별자가 되므로 내장 카테고리와 겹치면 안 된다.
_BUILTIN_CATEGORIES = frozenset({"related", "breaking", "headline", "realestate", *_TOPIC_MAP})
_DEFAULT_FEED_KEYWORDS: list[dict] = [
    {"key": "ai", "label": "AI", "query": "AI OR 인공지능 OR 생성형 AI OR 오픈AI"},
    {"key": "semi", "label": "반도체", "query": "반도체 OR HBM OR 파운드리 OR SK하이닉스 OR 삼성전자 반도체"},
]


async def _feed_keywords(storage: MissionStorage) -> list[dict]:
    raw = await storage.get_setting("newsroom_keywords")
    if not raw:
        return _DEFAULT_FEED_KEYWORDS
    try:
        items = json.loads(raw)
    except json.JSONDecodeError:
        return _DEFAULT_FEED_KEYWORDS
    return [it for it in items
            if isinstance(it, dict) and it.get("key") and it.get("query")]


class FeedKeywordItem(BaseModel):
    key: str
    label: str
    query: str


class FeedKeywordsRequest(BaseModel):
    items: list[FeedKeywordItem]


@router.get("/feed-keywords")
async def get_feed_keywords() -> dict:
    """뉴스룸 커스텀 키워드 카테고리 목록 (기본값 AI·반도체)."""
    return {"items": await _feed_keywords(_require_storage())}


@router.put("/feed-keywords")
async def set_feed_keywords(req: FeedKeywordsRequest) -> dict:
    """뉴스룸 커스텀 키워드 저장 — key 정규화·중복/내장 카테고리 충돌 제거 후 영속."""
    items: list[dict] = []
    seen: set[str] = set()
    for it in req.items:
        key = it.key.strip().lower()
        query = it.query.strip()
        if not key or not query or key in seen or key in _BUILTIN_CATEGORIES:
            continue
        seen.add(key)
        items.append({"key": key, "label": it.label.strip() or key, "query": query})
    await _require_storage().set_setting("newsroom_keywords", json.dumps(items, ensure_ascii=False))
    _feed_cache.clear()  # 키워드 변경 즉시 반영 (10분 캐시 무효화)
    return {"ok": True, "count": len(items)}


async def _my_companies(storage: MissionStorage) -> list[str]:
    """보유종목 + 관심종목 회사명 (국장=한글명). 속보 연관도 매칭·관련 검색용."""
    names: list[str] = []
    seen: set[str] = set()

    def add(s: str | None) -> None:
        v = (s or "").strip()
        if v and v not in seen:
            seen.add(v)
            names.append(v)

    try:
        from .portfolio import _current_holdings
        holdings, _, _ = await _current_holdings(storage)
        for h in holdings:
            disp, _mkt = ticker_display(str(h.get("symbol") or ""))
            add(disp or h.get("name"))
    except Exception:
        pass
    try:
        for w in await storage.list_ticker_watches():
            disp, _mkt = ticker_display(str(w.get("symbol") or ""))
            add(disp or w.get("label"))
    except Exception:
        pass
    return names


async def _related_queries(storage: MissionStorage) -> list[str]:
    """'내 관련' 검색어 — 등록한 뉴스 키워드 + 보유종목 + 관심종목 (중복 제거, 순서 보존)."""
    out: list[str] = []
    seen: set[str] = set()

    def add(s: str | None) -> None:
        v = (s or "").strip()
        if v and v not in seen:
            seen.add(v)
            out.append(v)

    for w in await storage.list_news_watches():
        add(w.get("keyword"))
    for name in await _my_companies(storage):
        add(name)
    return out


def _urgency_score(item: dict, companies: list[str]) -> int:
    """속보 긴급도 점수 — 긴급 키워드 + 내 보유/관심 회사 언급 + 최신성."""
    title = str(item.get("title") or "")
    score = sum(2 for kw in _URGENT_KW if kw in title)
    if any(c and c in title for c in companies):
        score += 5  # 내 종목 직접 언급은 가중치 크게
    # 최신성: 6시간 이내면 보너스
    ts = item.get("published_ts") or 0
    if ts and (time.time() - ts) < 6 * 3600:
        score += 1
    return score


@router.get("/feed")
async def news_feed(category: str = Query("headline"), limit: int = Query(20),
                    refresh: bool = Query(False)) -> dict:
    """카테고리 뉴스 — related(내 보유·키워드)/breaking/economy/society/world. 10분 캐시.

    refresh=true면 캐시를 무시하고 현 시점으로 다시 수집한다('수동 뉴스 서칭').
    related는 항목마다 매칭된 검색어를 tags로 부착하고, 결과가 있는 태그 목록을 반환한다
    (프런트의 해시태그 필터 컬럼용).
    """
    storage = _require_storage()
    now = time.time()
    # limit도 캐시 키에 포함 — limit=20 캐시가 limit=50 요청에 잘린 결과를 주던 정합성 버그
    cache_key = f"{category}:{limit}"
    cached = _feed_cache.get(cache_key)
    if not refresh and cached and now - cached[0] < 600:
        return cached[1]

    tags: list[str] = []
    custom_kw = None
    if category not in ("related", "breaking", "headline", "realestate") and category not in _TOPIC_MAP:
        custom_kw = next((k for k in await _feed_keywords(storage) if k["key"] == category), None)

    if category == "related":
        queries = (await _related_queries(storage))[:8]
        merged: dict[str, dict] = {}
        if queries:
            results = await asyncio.gather(
                *(fetch_google_news(q, 6) for q in queries), return_exceptions=True)
            for q, r in zip(queries, results):
                if not isinstance(r, list):
                    continue
                for it in r:
                    ex = merged.get(it["link"])
                    if ex:
                        if q not in ex["tags"]:
                            ex["tags"].append(q)
                    else:
                        merged[it["link"]] = {**it, "tags": [q]}
        items = sorted(merged.values(), key=lambda i: i.get("published_ts") or 0, reverse=True)[:limit]
        # 결과가 있는 태그만, 원래 검색어 순서 보존
        present: set[str] = set()
        for it in items:
            present.update(it.get("tags", []))
        tags = [q for q in queries if q in present]
    elif category in ("breaking", "headline"):
        # 속보 — 제목에 '속보'가 붙은 기사 위주. 헤드라인 토픽 + '속보' 검색 피드를 합쳐
        # 풀을 넓힌 뒤, 제목에 '속보' 포함을 1순위로 정렬(그 안에서 긴급도→최신순).
        companies = await _my_companies(storage)
        pool: dict[str, dict] = {}
        head, srch = await asyncio.gather(
            fetch_google_topic("headline", max(limit * 2, 30)),
            fetch_google_news("속보", max(limit * 2, 30)),
            return_exceptions=True,
        )
        for src in (head, srch):
            if isinstance(src, list):
                for it in src:
                    if it.get("link"):
                        pool.setdefault(it["link"], it)

        def _is_breaking(it: dict) -> bool:
            return "속보" in str(it.get("title") or "")

        scored = [(_urgency_score(it, companies), it.get("published_ts") or 0, it) for it in pool.values()]
        # 제목에 '속보' 있는 것 우선 → 긴급도 → 최신순
        scored.sort(key=lambda t: (_is_breaking(t[2]), t[0], t[1]), reverse=True)
        items = []
        for sc, _ts, it in scored[:limit]:
            mine = any(c and c in str(it.get("title") or "") for c in companies)
            items.append({**it, "urgent": _is_breaking(it) or sc >= 4, "mine": mine})
    elif category == "realestate":
        # 부동산 — Google News 토픽이 없어 검색 피드로 취합(부동산·아파트·분양·청약)
        items = await fetch_google_news("부동산 OR 아파트 OR 분양 OR 청약", limit)
    elif custom_kw:
        # ADMIN에서 관리하는 커스텀 키워드 카테고리 (기본값 AI·반도체) — realestate와 동일 패턴
        items = await fetch_google_news(custom_kw["query"], limit)
    else:
        items = await fetch_google_topic(_TOPIC_MAP.get(category, "headline"), limit)

    result = {"category": category, "items": items, "tags": tags}
    _feed_cache[cache_key] = (now, result)
    return result
