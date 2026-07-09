"""Claude 계정 사용량 한도 어댑터 (MAX 구독 rate-limit utilization).

Claude Code CLI가 저장한 OAuth 자격증명(`~/.claude/.credentials.json`)을 읽어
`GET https://api.anthropic.com/api/oauth/usage`를 호출한다 — claude.ai 설정의
"플랜 사용량 한도" 화면과 동일한 수치(현재 세션 5시간 / 주간 / 모델별 주간).

설계:
- 토큰은 읽기만 하고 어디에도 기록·전달하지 않는다 (Authorization 헤더 제외).
- 90초 모듈 캐시(_CACHE_TTL_SEC) — 위젯·페이지가 동시에 조회해도 외부 호출 최소화.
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
_CACHE_TTL_SEC = 90.0
_429_COOLDOWN_MIN_SEC = 180.0   # 429 시 최소 쿨다운 — Retry-After가 더 크면 그 값

# (timestamp, payload) — 캐시. 실패 응답도 캐시해 연타 호출 방지.
_cache: tuple[float, dict[str, Any]] | None = None
# 마지막 성공 페이로드 — 일시 실패(429 등) 동안 수치를 유지(stale)하기 위함
_last_good: dict[str, Any] | None = None
# 429 쿨다운 종료 시각 — 이 전까지 업스트림 호출 금지
_cooldown_until: float = 0.0


def _expire_windows(payload: dict[str, Any]) -> dict[str, Any]:
    """resets_at이 지난 윈도우를 0%로 강등 — stale 값 잔존 방지.

    실패(429·토큰 만료·네트워크)가 이어지는 동안 실제 5시간 세션이 리셋되면
    새 세션은 ~0%인데 마지막 성공값(예: 63%)이 무기한 표시되는 버그의 가드.
    리셋 직후의 실제 사용률은 0에 수렴하므로 0% 표기가 stale 값보다 정확하다.
    """
    from datetime import datetime, timezone
    now = datetime.now(timezone.utc)
    out = dict(payload)
    for key in ("session", "weekly", "weekly_sonnet", "weekly_opus"):
        w = out.get(key)
        if not (isinstance(w, dict) and w.get("resets_at")):
            continue
        try:
            reset = datetime.fromisoformat(str(w["resets_at"]).replace("Z", "+00:00"))
        except ValueError:
            continue
        if reset <= now:
            out[key] = {"pct": 0.0, "resets_at": None, "expired": True}
    return out


def _stale_or_fail(reason: str) -> dict[str, Any]:
    """마지막 성공값이 있으면 stale 표시로 유지(만료 윈도우는 0% 강등), 없으면 실패 응답."""
    if _last_good:
        return {**_expire_windows(_last_good), "stale": True, "stale_reason": reason}
    return {"available": False, "reason": reason}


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
    """계정 사용량 한도 조회 (90초 캐시).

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

    if now < _cooldown_until:
        # 429 쿨다운 중 — 업스트림을 건드리지 않고 마지막 성공값 유지
        wait_min = int((_cooldown_until - now) // 60) + 1
        result = _stale_or_fail(f"요청 한도 초과 — 약 {wait_min}분 후 자동 재시도")
        _cache = (now, result)
        return result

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
        # Claude Code가 다음 실행(=미션 1회)에 자동 갱신함 — 여기서 refresh를 시도하지 않는다.
        # 마지막 성공값이 있으면 stale로 유지해 화면이 통째로 비지 않게 한다(429 처리와 동일).
        return _stale_or_fail("Claude 토큰 만료 — 미션 실행 시 자동 갱신됩니다")

    headers = {
        "Authorization": f"Bearer {oauth['accessToken']}",
        "anthropic-beta": "oauth-2025-04-20",
        "anthropic-version": "2023-06-01",
    }
    global _last_good, _cooldown_until
    try:
        timeout = aiohttp.ClientTimeout(total=10)
        async with aiohttp.ClientSession(timeout=timeout) as session:
            async with session.get(_USAGE_URL, headers=headers) as resp:
                if resp.status == 429:
                    # 호출 한도 — Retry-After 존중하며 쿨다운, 마지막 성공값 유지
                    retry_after = 0.0
                    try:
                        retry_after = float(resp.headers.get("Retry-After", "0"))
                    except ValueError:
                        pass
                    _cooldown_until = time.time() + max(_429_COOLDOWN_MIN_SEC, retry_after)
                    logger.warning(
                        "claude_usage_rate_limited",
                        cooldown_sec=int(_cooldown_until - time.time()),
                    )
                    return _stale_or_fail("사용량 API 호출 한도 — 잠시 후 자동 재시도")
                if resp.status != 200:
                    logger.warning("claude_usage_http_error", status=resp.status)
                    return _stale_or_fail(f"사용량 조회 실패 (HTTP {resp.status})")
                data = await resp.json()
    except Exception as exc:
        logger.warning("claude_usage_fetch_failed", error=str(exc)[:200])
        return _stale_or_fail("네트워크 오류 — 잠시 후 다시 시도하세요.")

    result = {
        "available": True,
        "plan": _plan_from_tier(oauth.get("rateLimitTier")),
        "session": _window(data.get("five_hour")),
        "weekly": _window(data.get("seven_day")),
        "weekly_sonnet": _window(data.get("seven_day_sonnet")),
        "weekly_opus": _window(data.get("seven_day_opus")),
        "fetched_at": time.time(),
    }
    _last_good = result
    return result


__all__ = ["fetch_account_usage"]
