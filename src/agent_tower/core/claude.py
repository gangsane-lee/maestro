"""Anthropic SDK wrapper: 모델 라우팅, 비용 추적, 스트리밍."""

from __future__ import annotations

import os
import time
from typing import Any

import anthropic
import structlog

logger = structlog.get_logger()

# ── 모델 라우팅 테이블 ────────────────────────────────────────────────────────

MODEL_MAP: dict[str, str] = {
    # Tier 1 + 고판단 에이전트 → opus (extended thinking)
    "commander":     "claude-opus-4-7-20251001",
    "risk_manager":  "claude-opus-4-7-20251001",
    # Tier 2 + 코드 작성 에이전트 → sonnet
    "dev_orch":      "claude-sonnet-4-6-20251001",
    "invest_orch":   "claude-sonnet-4-6-20251001",
    "frontend":      "claude-sonnet-4-6-20251001",
    "backend":       "claude-sonnet-4-6-20251001",
    "database":      "claude-sonnet-4-6-20251001",
    "tester":        "claude-sonnet-4-6-20251001",
    "strategy":      "claude-sonnet-4-6-20251001",
    "backtester":    "claude-sonnet-4-6-20251001",
    "reporter":      "claude-sonnet-4-6-20251001",
    # 반복·결정론적 작업 → haiku
    "market_data":   "claude-haiku-4-5-20251001",
    "devops":        "claude-haiku-4-5-20251001",
}

# extended thinking을 활성화할 에이전트
THINKING_AGENTS: frozenset[str] = frozenset({"commander", "risk_manager"})
THINKING_BUDGET: int = 10_000  # tokens

# 토큰당 비용 (USD, 2025 기준 추정치)
_COST_PER_M: dict[str, dict[str, float]] = {
    "opus":   {"input": 15.0, "output": 75.0},
    "sonnet": {"input": 3.0,  "output": 15.0},
    "haiku":  {"input": 0.8,  "output": 4.0},
}


def _tier(model: str) -> str:
    if "opus" in model:
        return "opus"
    if "sonnet" in model:
        return "sonnet"
    return "haiku"


def estimate_cost(model: str, input_tokens: int, output_tokens: int) -> float:
    tier = _tier(model)
    c = _COST_PER_M.get(tier, _COST_PER_M["sonnet"])
    return (input_tokens * c["input"] + output_tokens * c["output"]) / 1_000_000


# ── Claude 클라이언트 ─────────────────────────────────────────────────────────

class ClaudeClient:
    """Anthropic AsyncAnthropic 래퍼."""

    def __init__(self, api_key: str | None = None) -> None:
        self._client = anthropic.AsyncAnthropic(
            api_key=api_key or os.environ.get("ANTHROPIC_API_KEY", ""),
        )
        self.total_cost: float = 0.0
        self.total_input_tokens: int = 0
        self.total_output_tokens: int = 0

    def model_for(self, agent_name: str) -> str:
        return MODEL_MAP.get(agent_name, "claude-sonnet-4-6-20251001")

    async def create(
        self,
        *,
        agent_name: str,
        system: str,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
        max_tokens: int = 8192,
    ) -> anthropic.types.Message:
        model = self.model_for(agent_name)

        kwargs: dict[str, Any] = {
            "model":      model,
            "system":     system,
            "messages":   messages,
            "max_tokens": max_tokens,
        }
        if tools:
            kwargs["tools"] = tools
        if agent_name in THINKING_AGENTS:
            kwargs["thinking"] = {
                "type":         "enabled",
                "budget_tokens": THINKING_BUDGET,
            }
            # extended thinking은 max_tokens을 thinking_budget보다 크게 요구
            kwargs["max_tokens"] = max(max_tokens, THINKING_BUDGET + 4096)

        t0 = time.monotonic()
        response: anthropic.types.Message = await self._client.messages.create(**kwargs)
        elapsed_ms = int((time.monotonic() - t0) * 1000)

        # 비용 누적
        usage = response.usage
        cost = estimate_cost(model, usage.input_tokens, usage.output_tokens)
        self.total_cost += cost
        self.total_input_tokens  += usage.input_tokens
        self.total_output_tokens += usage.output_tokens

        logger.debug(
            "claude_call",
            agent=agent_name,
            model=model,
            input_tokens=usage.input_tokens,
            output_tokens=usage.output_tokens,
            cost_usd=round(cost, 6),
            elapsed_ms=elapsed_ms,
        )
        return response

    def extract_text(self, response: anthropic.types.Message) -> str:
        """텍스트 블록만 추출."""
        parts: list[str] = []
        for block in response.content:
            if block.type == "text":
                parts.append(block.text)
        return "\n".join(parts).strip()

    def extract_tool_uses(
        self, response: anthropic.types.Message
    ) -> list[anthropic.types.ToolUseBlock]:
        return [b for b in response.content if b.type == "tool_use"]

    def cost_summary(self) -> str:
        return (
            f"총 비용: ${self.total_cost:.4f}  "
            f"입력 {self.total_input_tokens:,} / 출력 {self.total_output_tokens:,} 토큰"
        )
