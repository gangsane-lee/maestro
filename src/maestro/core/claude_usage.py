"""Claude 계정 사용량 한도 어댑터 (MAX 구독 rate-limit utilization).

Claude Code CLI가 저장한 OAuth 자격증명(`~/.claude/.credentials.json`)을 읽어
`GET https://api.anthropic.com/api/oauth/usage`를 호출한다 — claude.ai 설정의
"플랜 사용량 한도" 화면과 동일한 수치(현재 세션 5시간 / 주간 / 모델별 주간).

설계:
- 토큰은 읽기만 하고 어디에도 기록·전달하지 않는다 (Authorization 헤더 제외).
- 60초 모듈 캐시 — 위젯·페이지가 동시에 조회해도 외부 호출은 분당 1회.
- 모든 실패는 {"available": False, "reason": ...}로 강등 — 로컬 비용 집계는 항상 동작.
"""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

import aiohttp
import structlog

logger = structlog.get_logger()

_CREDENTIALS_PATH = Path.home() / ".claude" / ".credentials.json"
_USAGE_URL = "https://api.anthropic.com/api/oauth/usage"
_CACHE_TTL_SEC = 60.0

# (timestamp, payload) — 60초 캐시. 실패 응답도 캐시해 연타 호출 방지.
_cache: tuple[float, dict[str, Any]] | None = None


def _load_oauth() -> dict[str, Any] | None:
    """Claude CLI 자격증명에서 OAuth 블록 로드. 없으면 None."""
    try:
        data = json.loads(_CREDENTIALS_PATH.read_text("utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    oauth = data.get("claudeAiOauth")
    if not isinstance(oauth, dict) or not oauth.get("accessToken"):
        return None
    return oauth


def _plan_from_tier(rate_limit_tier: str | None) -> str | None:
    """'default_claude_max_20x' → 'Max (20x)' 형태로 변환."""
    if not rate_limit_tier:
        return None
    t = rate_limit_tier.lower()
    if "max" in t:
        mult = "20x" if "20x" in t else ("5x" if "5x" in t else "")
        return f"Max ({mult})" if mult else "Max"
    if "pro" in t:
        return "Pro"
    return rate_limit_tier


def _window(raw: Any) -> dict[str, Any] | None:
    """{'utilization': 13.0, 'resets_at': iso|None} → 정규화. 비어있으면 None."""
    if not isinstance(raw, dict) or raw.get("utilization") is None:
        return None
    return {
        "pct": round(float(raw["utilization"]), 1),
        "resets_at": raw.get("resets_at"),
    }


async def fetch_account_usage() -> dict[str, Any]:
    """계정 사용량 한도 조회 (60초 캐시).

    반환 형식::

        {"available": True, "plan": "Max (20x)",
         "session": {"pct": 13.0, "resets_at": "..."},      # 5시간 윈도우
         "weekly": {"pct": 3.0, "resets_at": "..."},        # 주간 모든 모델
         "weekly_sonnet": {...} | None, "weekly_opus": {...} | None,
         "fetched_at": epoch_sec}
        # 또는 {"available": False, "reason": "..."}
    """
    global _cache
    now = time.time()
    if _cache and now - _cache[0] < _CACHE_TTL_SEC:
        return _cache[1]

    result = await _fetch_uncached()
    _cache = (now, result)
    return result


async def _fetch_uncached() -> dict[str, Any]:
    oauth = _load_oauth()
    if oauth is None:
        return {
            "available": False,
            "reason": "Claude CLI 로그인 정보 없음 — 터미널에서 `claude` 실행 후 로그인하세요.",
        }

    expires_at_ms = oauth.get("expiresAt")
    if isinstance(expires_at_ms, (int, float)) and expires_at_ms / 1000 < time.time():
        # Claude Code가 다음 실행 시 자동 갱신함 — 여기서 refresh를 시도하지 않는다.
        return {
            "available": False,
            "reason": "Claude 토큰 만료 — Claude Code를 한 번 실행하면 자동 갱신됩니다.",
        }

    headers = {
        "Authorization": f"Bearer {oauth['accessToken']}",
        "anthropic-beta": "oauth-2025-04-20",
        "anthropic-version": "2023-06-01",
    }
    try:
        timeout = aiohttp.ClientTimeout(total=10)
        async with aiohttp.ClientSession(timeout=timeout) as session:
            async with session.get(_USAGE_URL, headers=headers) as resp:
                if resp.status != 200:
                    logger.warning("claude_usage_http_error", status=resp.status)
                    return {
                        "available": False,
                        "reason": f"사용량 조회 실패 (HTTP {resp.status})",
                    }
                data = await resp.json()
    except Exception as exc:
        logger.warning("claude_usage_fetch_failed", error=str(exc)[:200])
        return {"available": False, "reason": "네트워크 오류 — 잠시 후 다시 시도하세요."}

    return {
        "available": True,
        "plan": _plan_from_tier(oauth.get("rateLimitTier")),
        "session": _window(data.get("five_hour")),
        "weekly": _window(data.get("seven_day")),
        "weekly_sonnet": _window(data.get("seven_day_sonnet")),
        "weekly_opus": _window(data.get("seven_day_opus")),
        "fetched_at": time.time(),
    }


__all__ = ["fetch_account_usage"]
