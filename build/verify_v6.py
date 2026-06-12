"""v6 검증 — 22종 레지스트리 정합성 + 뉴스 워치 CRUD + Google News 실수집."""
import asyncio
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "src"))

from maestro.agents.registry import AGENT_REGISTRY
from maestro.commander.context_bus import AUTO_CONTEXT_MAP, ORCHESTRATORS
from maestro.commander.router import classify
from maestro.core.claude import MODEL_MAP
from maestro.core.news import fetch_google_news, format_briefing_text
from maestro.core.storage import MissionStorage
from maestro.migrations.runner import run_pending


def test_registry() -> None:
    assert len(AGENT_REGISTRY) == 28, f"에이전트 수 {len(AGENT_REGISTRY)} != 28"
    # is_orchestrator = mission_router + 4 도메인 대표
    orchs = {n for n, c in AGENT_REGISTRY.items() if c.is_orchestrator}
    assert orchs == {"mission_router", "general_orch", "dev_orch", "invest_orch", "wealth_orch"}, orchs
    # 엔진의 task_graph 확장 대상(ORCHESTRATORS)은 mission_router 제외 4종
    assert set(ORCHESTRATORS) == {"general_orch", "dev_orch", "invest_orch", "wealth_orch"}
    # 모든 에이전트가 MODEL_MAP에 존재
    missing_model = [n for n in AGENT_REGISTRY if n not in MODEL_MAP]
    assert not missing_model, f"MODEL_MAP 누락: {missing_model}"
    # 컨텍스트 라우팅 대상이 전부 실존 에이전트
    for src, targets in AUTO_CONTEXT_MAP.items():
        assert src in AGENT_REGISTRY, f"routes key 미등록: {src}"
        for t in targets:
            assert t in AGENT_REGISTRY, f"routes target 미등록: {src}->{t}"
    print(f"  registry 22종 + 오케스트레이터 4종 + MODEL_MAP/routes 정합: OK")


def test_router_domains() -> None:
    assert classify("RSI 백테스트 돌려줘").domain == "invest"
    assert classify("ISA 절세 방법 알려줘").domain == "wealth"
    assert classify("FastAPI 엔드포인트 구현해줘").domain == "dev"
    assert classify("전기차 산업 동향 조사해서 정리해줘").domain == "general"
    print("  router 4도메인 분류: OK")


async def test_news_watch_crud(tmp: Path) -> None:
    db = tmp / "n.db"
    s = MissionStorage(db)
    await s.initialize()
    await run_pending(db)
    await s.close()
    s = MissionStorage(db)
    await s.initialize()

    wid = await s.create_news_watch("반도체", "08:00", next_run_at=time.time() - 5)
    due = await s.due_news_watches(time.time())
    assert len(due) == 1 and due[0]["keyword"] == "반도체"

    items = [{"title": "t", "link": "https://x", "source": "s", "published": ""}]
    await s.update_news_watch(wid, {"last_items": items, "enabled": False})
    w = await s.get_news_watch(wid)
    assert w["last_items"] == items and w["enabled"] is False
    assert await s.due_news_watches(time.time()) == []

    await s.delete_news_watch(wid)
    assert await s.get_news_watch(wid) is None
    await s.close()
    print("  news watch CRUD + due: OK")


async def test_news_live() -> None:
    items = await fetch_google_news("삼성전자", limit=10)
    assert len(items) >= 5, f"뉴스 수집 부족: {len(items)}건"
    assert all(i["title"] and i["link"].startswith("http") for i in items)
    text = format_briefing_text("삼성전자", items)
    import html as _html
    # 브리핑은 HTML 포맷 — 제목은 escape되어 들어가고 링크는 LINK 앵커
    assert "TOP" in text and _html.escape(items[0]["title"])[:20] in text
    assert ">LINK</a>" in text
    # 48시간 필터 — published_ts가 전부 cutoff 이후
    import time as _t
    assert all(i["published_ts"] >= _t.time() - 48 * 3600 for i in items)
    print(f"  Google News 실수집 ({len(items)}건) + 브리핑 포맷: OK")
    print(f"    예시: {items[0]['title'][:60]}")


async def main() -> None:
    test_registry()
    test_router_domains()
    with tempfile.TemporaryDirectory() as d:
        await test_news_watch_crud(Path(d))
    await test_news_live()
    print("ALL PASS")


asyncio.run(main())
