"""Google News RSS 수집 — API 키 없이 키워드별 주요 뉴스 TOP N.

뉴스 브리핑 기능의 데이터 소스. LLM을 쓰지 않는 직접 수집 경로라
에이전트 파이프라인과 독립적으로 동작한다 (비용 0).
"""

from __future__ import annotations

import xml.etree.ElementTree as ET
from urllib.parse import quote

import aiohttp
import structlog

logger = structlog.get_logger()

_RSS_URL = "https://news.google.com/rss/search?q={q}&hl=ko&gl=KR&ceid=KR:ko"
_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) MAESTRO-NewsBriefing/1.0"


async def fetch_google_news(keyword: str, limit: int = 10) -> list[dict]:
    """키워드로 Google News 검색 RSS를 가져와 상위 limit건 반환.

    반환: [{"title": str, "link": str, "source": str, "published": str}]
    실패 시 빈 리스트 (호출자가 알림/UI에서 처리).
    """
    url = _RSS_URL.format(q=quote(keyword))
    try:
        timeout = aiohttp.ClientTimeout(total=15)
        async with aiohttp.ClientSession(timeout=timeout) as session:
            async with session.get(url, headers={"User-Agent": _UA}) as resp:
                if resp.status != 200:
                    logger.warning("news_fetch_http_error", keyword=keyword, status=resp.status)
                    return []
                raw = await resp.text()
    except Exception as exc:
        logger.warning("news_fetch_failed", keyword=keyword, error=str(exc)[:150])
        return []

    try:
        root = ET.fromstring(raw)
    except ET.ParseError as exc:
        logger.warning("news_rss_parse_failed", keyword=keyword, error=str(exc)[:150])
        return []

    items: list[dict] = []
    for item in root.iter("item"):
        title = (item.findtext("title") or "").strip()
        link = (item.findtext("link") or "").strip()
        if not title or not link:
            continue
        # Google News 제목은 "기사제목 - 언론사" 형식 — 언론사 분리
        source = item.findtext("source") or ""
        if not source and " - " in title:
            title, source = title.rsplit(" - ", 1)
        items.append({
            "title": title.strip()[:200],
            "link": link,
            "source": str(source).strip()[:50],
            "published": (item.findtext("pubDate") or "").strip(),
        })
        if len(items) >= limit:
            break

    logger.info("news_fetched", keyword=keyword, count=len(items))
    return items


def format_briefing_text(keyword: str, items: list[dict]) -> str:
    """텔레그램 발송용 브리핑 (HTML) — 긴 URL 대신 'LINK' 하이퍼링크."""
    import html as _html

    if not items:
        return f"📰 [{_html.escape(keyword)}] 오늘은 가져올 뉴스가 없습니다."
    lines = [f"📰 <b>[{_html.escape(keyword)}] 주요 뉴스 TOP {len(items)}</b>", ""]
    for i, it in enumerate(items, 1):
        title = _html.escape(it["title"])
        src = f" ({_html.escape(it['source'])})" if it.get("source") else ""
        link = _html.escape(it["link"], quote=True)
        lines.append(f"{i}. {title}{src} · <a href=\"{link}\">LINK</a>")
    # [:4000] 제거 — send_notification → send_telegram_chunks가 4096자 기준 자동 분할
    return "\n".join(lines)


__all__ = ["fetch_google_news", "format_briefing_text"]
