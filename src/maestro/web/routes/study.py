"""경제 메모리칩(스터디북) 엔드포인트 (/api/study).

사용자가 기입한 메모를 분석 에이전트로 분해·분류(미리보기)하고, 확인/수정 후 저장한다.
캘린더(이벤트)·종목/섹터 챕터·개념 노트로 누적 조회. 외부 계약은 additive only.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from pathlib import Path

import structlog
from fastapi import APIRouter, HTTPException, Query, UploadFile
from pydantic import BaseModel

from ...core import config
from ...core.load import mb_finished, mb_started
from ...core.storage import MissionStorage
from ...core.study import analyze_note, synthesize_company
from ...core.tickers import ticker_display
from ..mission_runner import search_cap, search_load

logger = structlog.get_logger()
router = APIRouter(prefix="/api/study", tags=["study"])


def _enrich(rows: list[dict]) -> list[dict]:
    """조회 결과에 표시용 종목명(국장=한글명)·시장(KR/US)을 보강. additive only."""
    for r in rows:
        name, market = ticker_display(str(r.get("ticker") or ""))
        r["ticker_name"] = name
        r["ticker_market"] = market
    return rows

_storage: MissionStorage | None = None
_IMG_SUFFIXES = {".png", ".jpg", ".jpeg", ".gif", ".webp"}


def _img_dir() -> Path:
    d = config.data_dir() / "study_images"
    d.mkdir(parents=True, exist_ok=True)
    return d


def init(storage: MissionStorage) -> None:
    global _storage
    _storage = storage


def _require_storage() -> MissionStorage:
    if not _storage:
        raise HTTPException(status_code=503, detail="스토리지 미초기화")
    return _storage


# ── 분석(미리보기) ─────────────────────────────────────────────────────────────

class AnalyzeRequest(BaseModel):
    raw_text: str = ""
    image_paths: list[str] = []


@router.post("/upload-image")
async def upload_image(file: UploadFile) -> dict:
    """클립보드/파일 이미지를 저장하고 분석에 쓸 절대경로를 반환."""
    suffix = Path(file.filename or "").suffix.lower() or ".png"
    if suffix not in _IMG_SUFFIXES:
        raise HTTPException(status_code=415, detail="이미지 파일만 업로드 가능(png/jpg/gif/webp)")
    data = await file.read()
    if len(data) > 12 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="이미지가 너무 큽니다(최대 12MB)")
    dest = _img_dir() / f"{uuid.uuid4().hex}{suffix}"
    dest.write_bytes(data)
    return {"path": str(dest), "name": file.filename or dest.name}


@router.post("/analyze")
async def analyze(req: AnalyzeRequest) -> dict:
    """원문(+이미지)을 분석해 분류된 entry 후보를 반환(저장 안 함). 미리보기 → 확인/수정용."""
    text = req.raw_text.strip()
    if not text and not req.image_paths:
        raise HTTPException(status_code=400, detail="내용 또는 이미지를 입력하세요")
    # 채팅 미션 + 메모리북 분석 합산 동시성 제한 — 초과 시 차단(불가 알림)
    cap = search_cap()
    if search_load() >= cap:
        raise HTTPException(status_code=429,
                            detail=f"검색 용량 초과 — 채팅·메모리북 분석을 합쳐 최대 {cap}개까지 동시에 가능합니다. 진행 중인 작업이 끝나면 다시 시도하세요.")
    mb_started()
    try:
        entries = await analyze_note(text, req.image_paths)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"분석 실패: {str(exc)[:200]}")
    finally:
        mb_finished()
    if not entries:
        raise HTTPException(status_code=422, detail="분석 결과가 비어 있습니다. 내용을 더 구체적으로 적어 보세요.")
    return {"entries": entries}


# ── 저장 ───────────────────────────────────────────────────────────────────────

class StudyEntryIn(BaseModel):
    kind: str = "concept"
    title: str = ""
    summary: str = ""
    body: str = ""
    ticker: str = ""
    sector: str = ""
    event_date: str = ""
    event_kind: str = ""
    importance: int = 3
    sentiment: str = "neutral"
    tags: list[str] = []


class SaveRequest(BaseModel):
    raw_text: str = ""
    entries: list[StudyEntryIn]
    book: str = "기본"


@router.post("/notes")
async def save_note(req: SaveRequest) -> dict:
    """확인/수정된 entries를 책(book=탭)에 저장. 노트=커밋(반영 이력) 단위로 항상 기록(원복 가능)."""
    storage = _require_storage()
    if not req.entries:
        raise HTTPException(status_code=400, detail="저장할 항목이 없습니다")
    note_id = await storage.create_study_note(req.raw_text.strip())  # 항상 커밋 로그 생성
    ids = await storage.add_study_entries(note_id, [e.model_dump() for e in req.entries], book=req.book)
    titles = ", ".join(e.title for e in req.entries[:3] if e.title)
    await storage.notify("memorybook", f"메모리북 저장 · {len(ids)}건",
                         titles or "메모 저장 완료", ref=f"note:{note_id}")
    return {"ok": True, "note_id": note_id, "ids": ids, "count": len(ids)}


# ── 조회 ───────────────────────────────────────────────────────────────────────

@router.get("/entries")
async def list_entries(
    ticker: str = Query(default=""), sector: str = Query(default=""),
    kind: str = Query(default=""), date_from: str = Query(default=""),
    date_to: str = Query(default=""), q: str = Query(default=""), book: str = Query(default=""),
) -> dict:
    rows = await _require_storage().list_study_entries(
        ticker=ticker, sector=sector, kind=kind, date_from=date_from, date_to=date_to, q=q, book=book)
    return {"items": _enrich(rows)}


@router.get("/books")
async def list_books() -> dict:
    """탭(book) 목록 — 항목이 있는 책 이름."""
    return {"items": await _require_storage().list_study_books()}


@router.get("/calendar")
async def calendar(date_from: str = Query(default=""), date_to: str = Query(default=""),
                   book: str = Query(default="")) -> dict:
    """이벤트(날짜 있는 항목) + D-day(오늘 기준)."""
    rows = await _require_storage().list_study_events(date_from=date_from, date_to=date_to, book=book)
    today = datetime.now().date()
    for r in rows:
        try:
            d = datetime.strptime(r["event_date"], "%Y-%m-%d").date()
            r["d_day"] = (d - today).days
        except (ValueError, KeyError):
            r["d_day"] = None
    return {"items": _enrich(rows)}


@router.get("/index")
async def index() -> dict:
    """목차 — 섹터/티커별 건수."""
    return await _require_storage().study_index()


class SynthRequest(BaseModel):
    ticker: str


@router.post("/company/synthesize")
async def company_synthesize(req: SynthRequest) -> dict:
    """한 기업의 누적 메모(event 제외)를 종합한 의견 생성. 같은 ticker의 모든 entry 고려."""
    storage = _require_storage()
    rows = await storage.list_study_entries(ticker=req.ticker)
    rows = [r for r in rows if r.get("kind") != "event"]
    if not rows:
        raise HTTPException(status_code=404, detail="해당 종목의 메모가 없습니다")
    name, _market = ticker_display(req.ticker)
    text = await synthesize_company(name or req.ticker, rows)
    if not text:
        raise HTTPException(status_code=502, detail="종합 의견 생성 실패")
    return {"ticker": req.ticker, "name": name or req.ticker, "synthesis": text, "count": len(rows)}


# ── 편집/삭제 ──────────────────────────────────────────────────────────────────

class EntryUpdate(BaseModel):
    kind: str | None = None
    title: str | None = None
    summary: str | None = None
    body: str | None = None
    ticker: str | None = None
    sector: str | None = None
    event_date: str | None = None
    event_kind: str | None = None
    importance: int | None = None
    sentiment: str | None = None
    tags: list[str] | None = None
    pinned: bool | None = None
    archived: bool | None = None


@router.patch("/entries/{entry_id}")
async def update_entry(entry_id: int, req: EntryUpdate) -> dict:
    n = await _require_storage().update_study_entry(entry_id, req.model_dump(exclude_unset=True))
    if n == 0:
        raise HTTPException(status_code=404, detail="항목 없음 또는 변경 없음")
    return {"ok": True, "id": entry_id}


@router.delete("/entries/{entry_id}")
async def delete_entry(entry_id: int) -> dict:
    n = await _require_storage().delete_study_entry(entry_id)
    if n == 0:
        raise HTTPException(status_code=404, detail="항목 없음")
    return {"deleted": entry_id}


# ── 반영 이력(커밋) / 원복 ──────────────────────────────────────────────────────

@router.get("/revisions")
async def list_revisions() -> dict:
    """반영 이력(저장 단위=커밋). 최신순, 현재 살아있는 항목 수·제목 요약·상태 포함."""
    return {"items": await _require_storage().list_study_notes()}


@router.post("/revisions/{note_id}/revert")
async def revert_revision(note_id: int) -> dict:
    """해당 커밋이 만든 항목을 모두 삭제(원복)하고 상태를 reverted로 표시."""
    storage = _require_storage()
    n = await storage.delete_study_entries_by_note(note_id)
    await storage.set_study_note_status(note_id, "reverted")
    return {"ok": True, "note_id": note_id, "deleted": n}


__all__ = ["router", "init"]
