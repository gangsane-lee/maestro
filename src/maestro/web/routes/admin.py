"""관리(ADMIN) 엔드포인트 — 주식 현황 잠금 비밀번호 검증/변경.

비밀번호는 PBKDF2-HMAC-SHA256(표준 라이브러리)으로 해시해 app_settings에 저장.
저장 형식: "pbkdf2$<iterations>$<salt_hex>$<hash_hex>" — 평문은 어디에도 남지 않는다.
서버는 127.0.0.1 전용 바인딩(개인용 단일 PC)이라 세션 토큰 없이 검증 결과만 반환.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import secrets

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from ...core.storage import MissionStorage

router = APIRouter(prefix="/api/admin", tags=["admin"])

_storage: MissionStorage | None = None

_PASS_KEY = "portfolio_pass_hash"   # PBKDF2 해시 (검증용)
_PBKDF2_ITER = 240_000
DEFAULT_PASSWORD = "0000"           # 최초 1회 시드 — ADMIN 탭에서 즉시 변경 권장


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, _PBKDF2_ITER)
    return f"pbkdf2${_PBKDF2_ITER}${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        algo, iter_s, salt_hex, hash_hex = stored.split("$")
        if algo != "pbkdf2":
            return False
        digest = hashlib.pbkdf2_hmac(
            "sha256", password.encode(), bytes.fromhex(salt_hex), int(iter_s)
        )
        return hmac.compare_digest(digest.hex(), hash_hex)
    except (ValueError, TypeError):
        return False


def init(storage: MissionStorage) -> None:
    global _storage
    _storage = storage


async def ensure_default(storage: MissionStorage) -> None:
    """비밀번호 미설정 시 기본값(0000) 해시를 시드 — lifespan에서 1회 호출."""
    if await storage.get_setting(_PASS_KEY) is None:
        await storage.set_setting(_PASS_KEY, hash_password(DEFAULT_PASSWORD))


def _require_storage() -> MissionStorage:
    if not _storage:
        raise HTTPException(status_code=503, detail="스토리지 미초기화")
    return _storage


class VerifyRequest(BaseModel):
    password: str


class ChangeRequest(BaseModel):
    current: str
    new: str


@router.post("/verify")
async def verify(req: VerifyRequest) -> dict:
    storage = _require_storage()
    stored = await storage.get_setting(_PASS_KEY)
    if stored is None:
        raise HTTPException(status_code=503, detail="비밀번호 미설정")
    ok = verify_password(req.password, stored)
    if not ok:
        # 무차별 대입 완화 — 실패 시 소폭 지연
        await asyncio.sleep(0.6)
    return {"ok": ok}


@router.post("/change-password")
async def change_password(req: ChangeRequest) -> dict:
    storage = _require_storage()
    stored = await storage.get_setting(_PASS_KEY)
    if stored is None or not verify_password(req.current, stored):
        raise HTTPException(status_code=403, detail="현재 비밀번호가 일치하지 않습니다")
    new = req.new.strip()
    if len(new) < 4:
        raise HTTPException(status_code=400, detail="새 비밀번호는 4자 이상")
    await storage.set_setting(_PASS_KEY, hash_password(new))
    return {"ok": True}


__all__ = ["router", "init", "ensure_default"]
