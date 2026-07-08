"""순자산(자산 탭) 엔드포인트 (/api/assets).

사용자 정의 자산/부채(보증금·대출·IRP·연금 등)를 등록·관리하고, 증권 기말자산을
자동 합산해 전체 순자산과 개별 항목 일별 스냅샷을 기록한다(증권 데이터 탭과 동일 패턴).
"""

from __future__ import annotations

import json
from datetime import datetime
from typing import Any

import structlog
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from ...core.storage import MissionStorage

logger = structlog.get_logger()
router = APIRouter(prefix="/api/assets", tags=["assets"])

_SECURITIES_LABEL = "주식 자산"
_SEC_INST_KEY = "securities_institution"
_HORIZONS = ("current", "retirement", "other")
_storage: MissionStorage | None = None


def init(storage: MissionStorage) -> None:
    global _storage
    _storage = storage


def _require_storage() -> MissionStorage:
    if not _storage:
        raise HTTPException(status_code=503, detail="스토리지 미초기화")
    return _storage


async def _securities_value(storage: MissionStorage) -> float:
    """증권 기말자산(원). KIS/수동 집계 실패 시 0."""
    try:
        from .portfolio import compute_balance
        bal = await compute_balance(storage)
        return float(bal.get("total_asset") or bal.get("eval_amount") or 0)
    except Exception as exc:
        logger.warning("securities_value_failed", error=str(exc)[:150])
        return 0.0


async def _all_items(storage: MissionStorage) -> tuple[list[dict[str, Any]], float, float, float]:
    """증권(자동) + 사용자 자산/부채 통합 목록 + (총자산, 총부채, 순자산)."""
    sec = await _securities_value(storage)
    sec_inst = await storage.get_setting(_SEC_INST_KEY)
    items: list[dict[str, Any]] = [
        {"id": None, "name": _SECURITIES_LABEL, "amount": sec, "kind": "asset",
         "group_name": "증권", "institution": sec_inst or "", "horizon": "current",
         "auto": True, "memo": "연동(자동)"},
    ]
    for a in await storage.list_assets():
        items.append({**a, "auto": False})
    total_asset = sum(i["amount"] for i in items if i["kind"] == "asset")
    total_liability = sum(i["amount"] for i in items if i["kind"] == "liability")
    return items, round(total_asset, 0), round(total_liability, 0), round(total_asset - total_liability, 0)


_GROUP_ORDER_KEY = "asset_group_order"


@router.get("")
async def get_assets() -> dict:
    """증권(자동) + 사용자 자산/부채 목록 + 합계 + 영역 순서."""
    storage = _require_storage()
    items, ta, tl, nw = await _all_items(storage)
    raw = await storage.get_setting(_GROUP_ORDER_KEY)
    try:
        group_order = json.loads(raw) if raw else []
    except (json.JSONDecodeError, TypeError):
        group_order = []
    return {"items": items, "total_asset": ta, "total_liability": tl, "net_worth": nw,
            "securities": items[0]["amount"], "group_order": group_order}


class AssetCreate(BaseModel):
    name: str
    amount: float = 0
    kind: str = "asset"          # asset | liability
    group_name: str = ""         # 영역(그룹)
    institution: str = ""        # 은행/증권 기관
    horizon: str = "current"     # current(현재) | retirement(노후)
    memo: str = ""


class AssetUpdate(BaseModel):
    name: str | None = None
    amount: float | None = None
    kind: str | None = None
    group_name: str | None = None
    institution: str | None = None
    horizon: str | None = None
    memo: str | None = None
    sort_order: int | None = None


@router.post("")
async def create_asset(req: AssetCreate) -> dict:
    name = req.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="자산명을 입력하세요")
    if req.kind not in ("asset", "liability"):
        raise HTTPException(status_code=400, detail="kind는 asset 또는 liability")
    horizon = req.horizon if req.horizon in _HORIZONS else "current"
    aid = await _require_storage().create_asset(
        name[:60], req.amount, req.kind, req.memo.strip()[:200],
        req.group_name.strip()[:40], req.institution.strip()[:40], horizon)
    return {"ok": True, "id": aid}


class ReorderRequest(BaseModel):
    ids: list[int]


@router.put("/reorder")
async def reorder_assets(req: ReorderRequest) -> dict:
    """자산 항목 순서를 주어진 id 순서대로 재배치."""
    n = await _require_storage().reorder_assets(req.ids)
    return {"ok": True, "reordered": n}


class GroupOrderRequest(BaseModel):
    groups: list[str]


@router.put("/group-order")
async def set_group_order(req: GroupOrderRequest) -> dict:
    """영역(그룹) 표시 순서 저장."""
    await _require_storage().set_setting(_GROUP_ORDER_KEY, json.dumps(req.groups, ensure_ascii=False))
    return {"ok": True, "groups": req.groups}


@router.patch("/{asset_id}")
async def update_asset(asset_id: int, req: AssetUpdate) -> dict:
    fields = req.model_dump(exclude_unset=True)
    if "name" in fields:
        fields["name"] = str(fields["name"]).strip()[:60]
    if "group_name" in fields and fields["group_name"] is not None:
        fields["group_name"] = str(fields["group_name"]).strip()[:40]
    if "institution" in fields and fields["institution"] is not None:
        fields["institution"] = str(fields["institution"]).strip()[:40]
    if "horizon" in fields and fields["horizon"] not in _HORIZONS:
        raise HTTPException(status_code=400, detail="horizon은 current/retirement/other")
    if "kind" in fields and fields["kind"] not in ("asset", "liability"):
        raise HTTPException(status_code=400, detail="kind는 asset 또는 liability")
    n = await _require_storage().update_asset(asset_id, fields)
    if n == 0:
        raise HTTPException(status_code=404, detail="자산 없음")
    return {"ok": True, "id": asset_id}


@router.delete("/{asset_id}")
async def delete_asset(asset_id: int) -> dict:
    n = await _require_storage().delete_asset(asset_id)
    if n == 0:
        raise HTTPException(status_code=404, detail="자산 없음")
    return {"deleted": asset_id}


class SecuritiesMeta(BaseModel):
    institution: str = ""


@router.put("/securities-meta")
async def set_securities_meta(req: SecuritiesMeta) -> dict:
    """주식 자산(자동 연동 항목)의 은행/증권 기관명 설정 — 자동 항목은 DB 행이 없어 별도 보관."""
    inst = req.institution.strip()[:40]
    await _require_storage().set_setting(_SEC_INST_KEY, inst)
    return {"ok": True, "institution": inst}


# ── 순자산 스냅샷 ──────────────────────────────────────────────────────────────

async def take_networth_snapshot(storage: MissionStorage, date: str | None = None) -> dict:
    """현재 자산 구성으로 오늘(또는 지정일) 순자산 + 개별 스냅샷 upsert."""
    if date is None:
        date = datetime.now().strftime("%Y-%m-%d")
    items, ta, tl, nw = await _all_items(storage)
    sec = items[0]["amount"]
    await storage.upsert_networth_snapshot(date, {
        "total_asset": ta, "total_liability": tl, "net_worth": nw, "securities": sec})
    rows = [{"name": i["name"], "kind": i["kind"], "amount": i["amount"]} for i in items]
    await storage.replace_asset_item_snapshots(date, rows)
    return {"date": date, "total_asset": ta, "total_liability": tl, "net_worth": nw,
            "securities": sec, "item_count": len(rows)}


@router.post("/snapshot")
async def create_networth_snapshot() -> dict:
    """지금 시점으로 순자산 + 개별 자산 스냅샷 1건 생성/갱신."""
    return await take_networth_snapshot(_require_storage())


@router.get("/snapshots")
async def get_networth_snapshots(start: str = Query(default=""), end: str = Query(default="")) -> dict:
    """기간 내 전체 순자산 일별 스냅샷."""
    rows = await _require_storage().list_networth_snapshots(start=start, end=end)
    return {"items": rows}


class NetworthUpdate(BaseModel):
    total_asset: float | None = None
    total_liability: float | None = None
    net_worth: float | None = None
    securities: float | None = None


@router.patch("/snapshots/{date}")
async def update_networth_snapshot_route(date: str, req: NetworthUpdate) -> dict:
    n = await _require_storage().update_networth_snapshot(date, req.model_dump(exclude_unset=True))
    if n == 0:
        raise HTTPException(status_code=404, detail="해당 날짜 스냅샷 없음")
    return {"ok": True, "date": date}


@router.delete("/snapshots/{date}")
async def delete_networth_snapshot_route(date: str) -> dict:
    n = await _require_storage().delete_networth_snapshot(date)
    if n == 0:
        raise HTTPException(status_code=404, detail="해당 날짜 스냅샷 없음")
    return {"deleted": n, "date": date}


# ── 개별 자산 스냅샷 ───────────────────────────────────────────────────────────

@router.get("/item-snapshots")
async def get_item_snapshots(start: str = Query(default=""), end: str = Query(default="")) -> dict:
    rows = await _require_storage().list_asset_item_snapshots(start=start, end=end)
    return {"items": rows}


class ItemSnapshotUpdate(BaseModel):
    amount: float


@router.patch("/item-snapshots/{date}")
async def update_item_snapshot(date: str, req: ItemSnapshotUpdate, name: str = Query(...)) -> dict:
    n = await _require_storage().update_asset_item_snapshot(date, name, req.amount)
    if n == 0:
        raise HTTPException(status_code=404, detail="해당 스냅샷 없음")
    return {"ok": True, "date": date, "name": name}


@router.delete("/item-snapshots/{date}")
async def delete_item_snapshot(date: str, name: str = Query(default="")) -> dict:
    n = await _require_storage().delete_asset_item_snapshot(date, name)
    if n == 0:
        raise HTTPException(status_code=404, detail="해당 스냅샷 없음")
    return {"deleted": n, "date": date, "name": name or None}


# ── 자산(순자산) 자동 스냅샷 설정 (ADMIN, 증권 일정과 분리) ─────────────────────────
NW_SNAP_TIME_KEY = "networth_snapshot_time"
NW_SNAP_EVERY_KEY = "networth_snapshot_every_days"
_DEFAULT_NW_TIME = "00:00"
_DEFAULT_NW_EVERY = 1
_MAX_NW_EVERY = 365


def _valid_hhmm(t: str) -> bool:
    parts = t.split(":")
    return (len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit()
            and 0 <= int(parts[0]) <= 23 and 0 <= int(parts[1]) <= 59)


@router.get("/snapshot-config")
async def get_networth_snapshot_config() -> dict:
    """자산 순자산·개별 항목 자동 스냅샷 시각(HH:MM)+주기(일). 증권과 별도 설정."""
    storage = _require_storage()
    raw_t = await storage.get_setting(NW_SNAP_TIME_KEY)
    raw_e = await storage.get_setting(NW_SNAP_EVERY_KEY)
    try:
        every = max(0, min(_MAX_NW_EVERY, int(raw_e))) if raw_e is not None else _DEFAULT_NW_EVERY
    except (ValueError, TypeError):
        every = _DEFAULT_NW_EVERY
    return {"snapshot_time": raw_t or _DEFAULT_NW_TIME, "snapshot_every_days": every}


class NwSnapshotConfig(BaseModel):
    snapshot_time: str
    snapshot_every_days: int | None = None


@router.put("/snapshot-config")
async def set_networth_snapshot_config(req: NwSnapshotConfig) -> dict:
    storage = _require_storage()
    t = req.snapshot_time.strip()
    if not _valid_hhmm(t):
        raise HTTPException(status_code=400, detail="시각은 HH:MM(00:00~23:59) 형식이어야 합니다")
    await storage.set_setting(NW_SNAP_TIME_KEY, t)
    every = _DEFAULT_NW_EVERY
    if req.snapshot_every_days is not None:
        every = req.snapshot_every_days
        if not (0 <= every <= _MAX_NW_EVERY):
            raise HTTPException(status_code=400, detail=f"주기는 0~{_MAX_NW_EVERY}일 (0=끔)")
        await storage.set_setting(NW_SNAP_EVERY_KEY, str(every))
    return {"ok": True, "snapshot_time": t, "snapshot_every_days": every}
