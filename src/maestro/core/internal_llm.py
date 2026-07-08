"""사내 LLM API 어댑터 — OpenAI 호환 chat/completions 호출 (LLM_PROVIDER=internal).

연결 정보(base URL·API 키·모델명·타임아웃)는 전부 core/config.py — 즉 마스터
파일(config/master.env) — 에서만 읽는다. 이 모듈에 상수를 추가하지 말 것.

claude_cli 경로와의 차이:
- CLI subprocess가 아닌 순수 HTTP 호출 — 도구(Bash·WebSearch·파일IO) 실행 없음.
- 스트리밍 없이 완성 응답 1회 수신 후 on_progress로 한 번에 전달.
- 사내 게이트웨이는 과금이 없으므로 cost는 항상 0.0.

사내 API가 OpenAI 호환이 아니면 _build_payload / _extract_content 두 함수만
게이트웨이 스펙에 맞게 고치면 된다 — 나머지 코드는 스펙 중립.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable

import aiohttp
import structlog

from . import config

logger = structlog.get_logger()

_RETRIES = 3
_BACKOFF_BASE_S = 1.5
# 게이트웨이 일시 장애로 재시도할 HTTP 상태
_RETRYABLE_STATUS = frozenset({429, 500, 502, 503, 504})

# claude_cli 프리앰블(도구 사용 지시)과 달리 텍스트 전용 버전.
# OUTPUT CONTRACT(마지막 ```json 블록)는 commander/parser가 의존하므로 반드시 유지.
_TEXT_PREAMBLE = (
    "NON-INTERACTIVE: you run unattended inside a pipeline. NEVER ask the user a\n"
    "question, request confirmation, or stop to wait for input. If information is\n"
    "missing, state your assumption explicitly (\"가정: ...\") and proceed.\n\n"
    "You have NO tool access (no shell, no web, no file IO) — answer from the\n"
    "prompt content and your own knowledge only. Do not claim to have run code.\n\n"
    "OUTPUT CONTRACT: your response MUST end with exactly ONE ```json block — your\n"
    "structured output. It must be the LAST thing in the response, valid strict\n"
    "JSON (no comments, no trailing commas), and no other ```json fence may appear\n"
    "after it. If you show JSON earlier, use a plain ``` fence.\n\n"
    "FINAL ANSWER: written in Korean.\n\n"
)


def _build_payload(model: str, system_prompt: str, prompt: str) -> dict:
    return {
        "model": model,
        "messages": [
            {"role": "system", "content": _TEXT_PREAMBLE + system_prompt},
            {"role": "user", "content": prompt},
        ],
        "max_tokens": config.internal_llm_max_tokens(),
        "stream": False,
    }


def _extract_content(data: dict) -> str:
    """OpenAI 호환 응답에서 본문 추출. 스펙이 다르면 이 함수만 수정."""
    try:
        return data["choices"][0]["message"]["content"] or ""
    except (KeyError, IndexError, TypeError):
        return ""


async def run_internal_agent(
    *,
    agent_name: str,
    model: str,
    system_prompt: str,
    prompt: str,
    on_progress: Callable[[dict], Awaitable[None]] | None = None,
) -> tuple[str, float]:
    """사내 LLM을 1회 호출하고 (content, cost_usd=0.0)를 반환한다.

    실패 시에도 예외를 올리지 않고 "[오류] ..." content를 반환 — claude.py의
    실패 규약과 동일하게 commander 파이프라인이 계속 진행되도록 한다.
    """
    base = config.internal_llm_base_url()
    if not base:
        msg = "[오류] INTERNAL_LLM_BASE_URL이 비어 있음 — config/master.env를 확인하세요."
        logger.error("internal_llm_no_base_url", agent=agent_name)
        return msg, 0.0

    url = base + config.internal_llm_chat_path()
    headers = {"Content-Type": "application/json"}
    api_key = config.internal_llm_api_key()
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    payload = _build_payload(model, system_prompt, prompt)
    timeout = aiohttp.ClientTimeout(total=config.internal_llm_timeout_s())
    last_err = ""

    for attempt in range(_RETRIES):
        try:
            connector = (None if config.internal_llm_verify_ssl()
                         else aiohttp.TCPConnector(ssl=False))
            async with aiohttp.ClientSession(timeout=timeout, connector=connector) as session:
                async with session.post(url, json=payload, headers=headers) as resp:
                    body = await resp.text()
                    if resp.status in _RETRYABLE_STATUS:
                        last_err = f"HTTP {resp.status}: {body[:200]}"
                        raise aiohttp.ClientResponseError(
                            resp.request_info, resp.history, status=resp.status)
                    if resp.status != 200:
                        last_err = f"HTTP {resp.status}: {body[:300]}"
                        logger.error("internal_llm_http_error", agent=agent_name,
                                     status=resp.status, body=body[:300])
                        return f"[오류] 사내 LLM 응답 오류 — {last_err}", 0.0

                    content = _extract_content(json.loads(body))
                    if on_progress and content:
                        await on_progress({"progress_type": "text_delta", "text": content})
                    logger.debug("internal_llm_done", agent=agent_name, model=model,
                                 content_len=len(content))
                    return content, 0.0
        except (aiohttp.ClientError, asyncio.TimeoutError, json.JSONDecodeError) as exc:
            last_err = last_err or f"{type(exc).__name__}: {exc}"
            if attempt < _RETRIES - 1:
                logger.warning("internal_llm_retry", agent=agent_name,
                               attempt=attempt + 1, error=last_err[:200])
                await asyncio.sleep(_BACKOFF_BASE_S * (attempt + 1))
                last_err = ""
                continue

    logger.error("internal_llm_failed", agent=agent_name, error=last_err[:300])
    return f"[오류] 사내 LLM 호출 실패({_RETRIES}회 재시도) — {last_err}", 0.0
