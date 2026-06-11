"""텔레그램 통합 검증 — v4 source 컬럼 round-trip + 맥락 빌더 + 봇 모듈 import."""
import asyncio
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "src"))

from maestro.core.storage import MissionStorage
from maestro.migrations.runner import run_pending
from maestro.telegram.bot import ContextStore, build_mission_with_context, create_application  # noqa: F401


async def test_source_roundtrip(tmp: Path) -> None:
    db = tmp / "m.db"
    s = MissionStorage(db)
    await s.initialize()
    await run_pending(db)
    await s.close()
    s = MissionStorage(db)
    await s.initialize()

    web_id = await s.insert_mission_draft("웹 미션", time.time(), None, "balanced", "tr_a", source="web")
    tg_id = await s.insert_mission_draft("텔레그램 미션", time.time(), None, "balanced", "tr_b", source="telegram")
    rows = await s.recent_missions(10)
    by_id = {r["id"]: r for r in rows}
    assert by_id[web_id]["source"] == "web", by_id
    assert by_id[tg_id]["source"] == "telegram", by_id

    detail = await s.get_mission(tg_id)
    assert detail["source"] == "telegram", detail
    await s.close()
    print("  v4 source round-trip: OK")


async def test_context_store(tmp: Path) -> None:
    store = ContextStore(tmp / "ctx.json", ttl_hours=48)
    await store.add(111, "user", "리액트 투두앱 만들어줘")
    await store.add(111, "assistant", "(성공) 투두앱 생성 완료")
    # 2일 지난 항목은 prune되는지 — ts 직접 조작
    store._data["111"].insert(0, {"ts": time.time() - 49 * 3600, "role": "user", "text": "오래된 요청"})
    hist = await store.history(111)
    assert len(hist) == 2, hist
    assert all("오래된" not in e["text"] for e in hist)

    mission = build_mission_with_context(hist, "다크모드 추가해줘")
    assert "이전 대화 맥락" in mission and "다크모드 추가해줘" in mission
    assert "투두앱 생성 완료" in mission
    print("  ContextStore 48h prune + 맥락 주입: OK")

    # 영속성 — 새 인스턴스로 다시 로드
    store2 = ContextStore(tmp / "ctx.json")
    hist2 = await store2.history(111)
    assert len(hist2) == 2
    print("  ContextStore 파일 영속: OK")


async def main() -> None:
    with tempfile.TemporaryDirectory() as d:
        tmp = Path(d)
        await test_source_roundtrip(tmp)
        await test_context_store(tmp)
    print("ALL PASS")


asyncio.run(main())
