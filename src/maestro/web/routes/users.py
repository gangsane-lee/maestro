"""사용자 계정 + 로그인 엔드포인트 (/api/users).

로컬 단일 사용자 관리 — ID/비밀번호/관리자/비고/활성화 CRUD + 로그인 검증.
기본 sa 계정(fixed=1)은 수정/삭제 불가. 서버가 127.0.0.1 바인딩이라 로컬 전용이며,
password는 관리 그리드에서 표시/편집해야 하므로 평문으로 저장한다(설계상 의도).
"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from ...core.storage import MissionStorage

router = APIRouter(prefix="/api/users", tags=["users"])

_storage: MissionStorage | None = None


def init(storage: MissionStorage) -> None:
    global _storage
    _storage = storage


def _require() -> MissionStorage:
    if not _storage:
        raise HTTPException(status_code=503, detail="스토리지 미초기화")
    return _storage


class UserCreate(BaseModel):
    username: str
    password: str
    is_admin: bool = False
    note: str = ""
    active: bool = True
    nickname: str = ""


class UserUpdate(BaseModel):
    username: str | None = None
    password: str | None = None
    is_admin: bool | None = None
    note: str | None = None
    active: bool | None = None
    nickname: str | None = None


class LoginRequest(BaseModel):
    username: str
    password: str


class ProfileUpdate(BaseModel):
    """셀프서비스 프로필 변경 — 헤더 계정 메뉴에서 사용.

    닉네임은 자유 변경, 비밀번호 변경은 현재 비밀번호 검증 필수.
    fixed 계정(sa)도 본인 프로필(닉네임·비밀번호)은 여기서 변경 가능 —
    PATCH /users/{id}의 fixed 차단은 계정 삭제/권한 변경 방지용이다.
    """
    username: str
    nickname: str | None = None
    new_password: str | None = None
    current_password: str | None = None


@router.get("")
async def list_users() -> dict:
    storage = _require()
    return {"items": await storage.list_users()}


@router.post("")
async def create_user(req: UserCreate) -> dict:
    storage = _require()
    username = req.username.strip()
    if not username or not req.password:
        raise HTTPException(status_code=400, detail="ID와 비밀번호는 필수입니다")
    if await storage.get_user_by_username(username):
        raise HTTPException(status_code=409, detail="이미 존재하는 ID입니다")
    uid = await storage.create_user(username, req.password, req.is_admin, req.note.strip(),
                                    req.active, nickname=req.nickname.strip()[:20])
    return {"id": uid}


@router.patch("/{user_id}")
async def update_user(user_id: int, req: UserUpdate) -> dict:
    storage = _require()
    user = await storage.get_user(user_id)
    if not user:
        raise HTTPException(status_code=404, detail="사용자 없음")
    if user["fixed"]:
        raise HTTPException(status_code=403, detail="기본 관리자 계정은 변경할 수 없습니다")
    fields = {k: v for k, v in req.model_dump().items() if v is not None}
    if "username" in fields:
        fields["username"] = str(fields["username"]).strip()
        if not fields["username"]:
            raise HTTPException(status_code=400, detail="ID는 비울 수 없습니다")
        other = await storage.get_user_by_username(fields["username"])
        if other and other["id"] != user_id:
            raise HTTPException(status_code=409, detail="이미 존재하는 ID입니다")
    if "password" in fields and not fields["password"]:
        raise HTTPException(status_code=400, detail="비밀번호는 비울 수 없습니다")
    await storage.update_user(user_id, fields)
    return {"ok": True, "id": user_id}


@router.delete("/{user_id}")
async def delete_user(user_id: int) -> dict:
    storage = _require()
    user = await storage.get_user(user_id)
    if not user:
        raise HTTPException(status_code=404, detail="사용자 없음")
    if user["fixed"]:
        raise HTTPException(status_code=403, detail="기본 관리자 계정은 삭제할 수 없습니다")
    deleted = await storage.delete_user(user_id)
    return {"deleted": deleted}


@router.post("/login")
async def login(req: LoginRequest) -> dict:
    storage = _require()
    user = await storage.get_user_by_username(req.username.strip())
    if not user or user["password"] != req.password:
        raise HTTPException(status_code=401, detail="ID 또는 비밀번호가 일치하지 않습니다")
    if not user["active"]:
        raise HTTPException(status_code=403, detail="비활성화된 계정입니다")
    return {"ok": True, "id": user["id"], "username": user["username"],
            "nickname": user["nickname"], "is_admin": bool(user["is_admin"])}


@router.post("/profile")
async def update_profile(req: ProfileUpdate) -> dict:
    """본인 계정 프로필 변경 (닉네임·비밀번호) — 헤더 계정 메뉴 전용."""
    storage = _require()
    user = await storage.get_user_by_username(req.username.strip())
    if not user or not user["active"]:
        raise HTTPException(status_code=404, detail="사용자 없음")

    fields: dict = {}
    if req.nickname is not None:
        fields["nickname"] = req.nickname.strip()[:20]
    if req.new_password:
        if not req.current_password or user["password"] != req.current_password:
            raise HTTPException(status_code=401, detail="현재 비밀번호가 일치하지 않습니다")
        if len(req.new_password) < 4:
            raise HTTPException(status_code=400, detail="새 비밀번호는 4자 이상이어야 합니다")
        fields["password"] = req.new_password
    if not fields:
        raise HTTPException(status_code=400, detail="변경할 항목이 없습니다")

    await storage.update_user(user["id"], fields)
    updated = await storage.get_user(user["id"])
    assert updated is not None
    return {"ok": True, "id": updated["id"], "username": updated["username"],
            "nickname": updated["nickname"], "is_admin": bool(updated["is_admin"]),
            "password_changed": "password" in fields}


__all__ = ["router", "init"]
