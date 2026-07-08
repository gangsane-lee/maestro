"""Google News RSS 수집 — API 키 없이 키워드별 주요 뉴스 TOP N.

뉴스 브리핑 기능의 데이터 소스. LLM을 쓰지 않는 직접 수집 경로라
에이전트 파이프라인과 독립적으로 동작한다 (비용 0).
"""

from __future__ import annotations

import time
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime
from urllib.parse import quote

import aiohttp
import structlog

logger = structlog.get_logger()

# when:2d — Google News 검색 기간 연산자(서버 측 최근 2일 필터).
# 응답에서도 pubDate를 파싱해 48시간 컷을 한 번 더 적용한다(이중 안전).
_RSS_URL = "https://news.google.com/rss/search?q={q}%20when:2d&hl=ko&gl=KR&ceid=KR:ko"
_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) MAESTRO-NewsBriefing/1.0"
MAX_AGE_HOURS = 48.0


def _pub_ts(pub_date: str) -> float | None:
    """RFC822 pubDate → epoch sec. 파싱 불가면 None."""
    try:
        return parsedate_to_datetime(pub_date).timestamp()
    except (TypeError, ValueError):
        return None


# Google News 토픽 피드 (Korean). 카테고리별 주요 뉴스 — 검색이 아닌 섹션 피드.
_TOPIC_URLS = {
    "headline":   "https://news.google.com/rss?hl=ko&gl=KR&ceid=KR:ko",
    "business":   "https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=ko&gl=KR&ceid=KR:ko",
    "nation":     "https://news.google.com/rss/headlines/section/topic/NATION?hl=ko&gl=KR&ceid=KR:ko",
    "world":      "https://news.google.com/rss/headlines/section/topic/WORLD?hl=ko&gl=KR&ceid=KR:ko",
    "technology": "https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=ko&gl=KR&ceid=KR:ko",
}


# 공유 세션 — related 카테고리는 쿼리 8개를 gather로 동시 실행하는데, 세션을
# 호출마다 만들면 각각 새 TLS 핸드셰이크가 붙는다. 생성자는 동기라 race 없음.
_session: aiohttp.ClientSession | None = None


def _get_session() -> aiohttp.ClientSession:
    global _session
    if _session is None or _session.closed:
        _session = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=15))
    return _session


async def close_session() -> None:
    """lifespan 종료 시 세션 정리 (미호출 시 경고 로그만, 기능 영향 없음)."""
    if _session and not _session.closed:
        await _session.close()


async def _fetch_rss(url: str, label: str) -> str | None:
    """RSS 본문 가져오기. 실패 시 None."""
    try:
        session = _get_session()
        async with session.get(url, headers={"User-Agent": _UA}) as resp:
            if resp.status != 200:
                logger.warning("news_fetch_http_error", label=label, status=resp.status)
                return None
            return await resp.text()
    except Exception as exc:
        logger.warning("news_fetch_failed", label=label, error=str(exc)[:150])
        return None


def _parse_rss(raw: str, limit: int, apply_cutoff: bool = True) -> list[dict]:
    """RSS XML → [{title, link, source, published, published_ts}] 최신순 limit건."""
    try:
        root = ET.fromstring(raw)
    except ET.ParseError as exc:
        logger.warning("news_rss_parse_failed", error=str(exc)[:150])
        return []
    cutoff = time.time() - MAX_AGE_HOURS * 3600
    items: list[dict] = []
    for item in root.iter("item"):
        title = (item.findtext("title") or "").strip()
        link = (item.findtext("link") or "").strip()
        if not title or not link:
            continue
        published = (item.findtext("pubDate") or "").strip()
        ts = _pub_ts(published)
        if apply_cutoff and (ts is None or ts < cutoff):
            continue
        # Google News 제목은 "기사제목 - 언론사" 형식 — 언론사 분리
        source = item.findtext("source") or ""
        if not source and " - " in title:
            title, source = title.rsplit(" - ", 1)
        items.append({
            "title": title.strip()[:200],
            "link": link,
            "source": str(source).strip()[:50],
            "published": published,
            "published_ts": ts or 0.0,
        })
    items.sort(key=lambda i: i["published_ts"], reverse=True)
    return items[:limit]


async def fetch_google_news(keyword: str, limit: int = 10) -> list[dict]:
    """키워드로 Google News 검색 RSS를 가져와 최근 48시간 기사 최신순 limit건 반환.

    반환: [{"title", "link", "source", "published", "published_ts"}]. 실패 시 빈 리스트.
    """
    raw = await _fetch_rss(_RSS_URL.format(q=quote(keyword)), f"kw:{keyword}")
    items = _parse_rss(raw, limit) if raw else []
    logger.info("news_fetched", keyword=keyword, count=len(items))
    return items


async def fetch_google_topic(topic: str, limit: int = 20) -> list[dict]:
    """Google News 토픽 피드(headline/business/nation/world/technology) 최신순 limit건.

    헤드라인 섹션은 항상 비교적 최신이라 48h 컷오프는 적용하지 않는다(빈 결과 방지).
    """
    url = _TOPIC_URLS.get(topic, _TOPIC_URLS["headline"])
    raw = await _fetch_rss(url, f"topic:{topic}")
    items = _parse_rss(raw, limit, apply_cutoff=False) if raw else []
    logger.info("news_topic_fetched", topic=topic, count=len(items))
    return items


def format_briefing_text(keyword: str, items: list[dict]) -> str:
    """텔레그램 발송용 브리핑 (HTML) — '번호. 뉴스 제목 (LINK)' 한 줄 형식.

    각 기사를 '1. 제목 (LINK)'로 표기하고, 긴 URL 대신 'LINK'를 하이퍼링크로 건다.
    """
    import html as _html

    if not items:
        return f"📰 [{_html.escape(keyword)}] 오늘은 가져올 뉴스가 없습니다."
    lines = [f"📰 <b>[{_html.escape(keyword)}] 주요 뉴스 TOP {len(items)}</b>", ""]
    for i, it in enumerate(items, 1):
        title = _html.escape(it["title"])
        link = _html.escape(it["link"], quote=True)
        lines.append(f"{i}. {title} (<a href=\"{link}\">LINK</a>)")
    # [:4000] 제거 — send_notification → send_telegram_chunks가 4096자 기준 자동 분할
    return "\n".join(lines)


__all__ = ["fetch_google_news", "fetch_google_topic", "format_briefing_text"]
