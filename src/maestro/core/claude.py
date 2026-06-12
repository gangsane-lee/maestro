"""claude-agent-sdk 래퍼: 모델 라우팅, 비용 추적 (MAX CLI 인증 사용 — API 과금 없음)."""

from __future__ import annotations

import asyncio
import os
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path

import structlog
from claude_agent_sdk import (
    AssistantMessage,
    ClaudeAgentOptions,
    ResultMessage,
    TaskProgressMessage,
    TextBlock,
    ThinkingBlock,
    ThinkingConfigAdaptive,
    ToolResultBlock,
    ToolUseBlock,
    query,
)

logger = structlog.get_logger()

# ── RunOptions ────────────────────────────────────────────────────────────────

@dataclass
class RunOptions:
    """미션 실행 옵션 (모델 오버라이드, Effort 레벨, 권한 모드)."""
    model_override: str | None = None
    effort: str = "balanced"              # "balanced" | "thorough" | "max" | "xhigh" | "ultracode"
    permission_mode: str = "bypassPermissions"  # "bypassPermissions" | "acceptEdits" | "plan" | "default"


# ── 모델 프로모션 헬퍼 ──────────────────────────────────────────────────────────

_MODEL_TIER: dict[str, int] = {
    "claude-haiku-4-5-20251001": 0,
    "claude-sonnet-4-6":         1,
    "claude-opus-4-7":           2,
    "claude-fable-5":            3,
}
_TIER_MODEL: dict[int, str] = {v: k for k, v in _MODEL_TIER.items()}

def _promote(model: str, steps: int = 1, cap: int = 3) -> str:
    """cap: 승격 상한 티어 — max는 opus(2)까지, xhigh/ultracode만 fable(3) 도달."""
    tier = _MODEL_TIER.get(model, 1)
    return _TIER_MODEL.get(min(tier + steps, cap), model)


_EFFORT_MULTIPLIER: dict[str, float] = {
    "balanced":  1.0,
    "thorough":  1.5,
    "max":       2.0,
    "xhigh":     2.5,
    "ultracode": 3.0,
}

# ── 모델 라우팅 테이블 ────────────────────────────────────────────────────────

MODEL_MAP: dict[str, str] = {
    # 분류/게이트 — opus (commander는 파서 호환 별칭, risk_manager는 승인 게이트)
    "commander":    "claude-opus-4-7",
    "risk_manager": "claude-opus-4-7",
    # 라우터 — 기계적 분류라 haiku로 충분, 지연 최소화
    "mission_router": "claude-haiku-4-5-20251001",
    # 카테고리 대표 오케스트레이터 → sonnet
    "general_orch": "claude-sonnet-4-6",
    "dev_orch":     "claude-sonnet-4-6",
    "invest_orch":  "claude-sonnet-4-6",
    "wealth_orch":  "claude-sonnet-4-6",
    # general 도메인 워커 → sonnet (data_analyst·domain_expert·decision_planner 신규)
    "general":      "claude-sonnet-4-6",
    "researcher":   "claude-sonnet-4-6",
    "writer":       "claude-sonnet-4-6",
    "data_analyst":     "claude-sonnet-4-6",
    "domain_expert":    "claude-sonnet-4-6",
    "decision_planner": "claude-sonnet-4-6",
    # dev 워커 → sonnet (devops·docs_writer만 haiku)
    "frontend":     "claude-sonnet-4-6",
    "backend":      "claude-sonnet-4-6",
    "database":     "claude-sonnet-4-6",
    "tester":       "claude-sonnet-4-6",
    "code_reviewer": "claude-sonnet-4-6",
    # invest 워커 → sonnet (equity_analyst·technical_analyst 신규, market_data만 haiku)
    "strategy":     "claude-sonnet-4-6",
    "backtester":   "claude-sonnet-4-6",
    "reporter":     "claude-sonnet-4-6",
    "equity_analyst":    "claude-sonnet-4-6",
    "technical_analyst": "claude-sonnet-4-6",
    # wealth 워커 → sonnet
    "portfolio_manager": "claude-sonnet-4-6",
    "budget_planner":    "claude-sonnet-4-6",
    "tax_advisor":  "claude-sonnet-4-6",
    # 반복·결정론적 작업 → haiku
    "market_data":  "claude-haiku-4-5-20251001",
    "devops":       "claude-haiku-4-5-20251001",
    "docs_writer":  "claude-haiku-4-5-20251001",
}

# 중첩 Claude 프로세스 감지 방지를 위해 제거할 환경 변수
_SESSION_MARKERS: frozenset[str] = frozenset({
    "CLAUDECODE",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_AGENT_SDK_VERSION",
    "CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING",
    "AI_AGENT",
    "CLAUDE_CODE_EXECPATH",
    "CLAUDE_CODE_GIT_BASH_PATH",
    "ELECTRON_RUN_AS_NODE",  # Claude Code가 이 값을 1로 설정함 → 서브프로세스에서 제거
})

# 환경변수는 프로세스 시작 후 거의 변경 안 됨 — 1회만 계산
_clean_env_cache: dict[str, str] | None = None


def _get_clean_env() -> dict[str, str]:
    global _clean_env_cache
    if _clean_env_cache is None:
        _clean_env_cache = {k: v for k, v in os.environ.items() if k not in _SESSION_MARKERS}
    return _clean_env_cache


class ClaudeClient:
    """claude-agent-sdk 래퍼 (MAX 계정 CLI 인증 사용, API Key 불필요)."""

    def __init__(self) -> None:
        self.total_cost: float = 0.0

    def model_for(self, agent_name: str) -> str:
        return MODEL_MAP.get(agent_name, "claude-sonnet-4-6")

    async def run_agent(
        self,
        *,
        agent_name: str,
        system_prompt: str,
        prompt: str,
        cwd: Path | str,
        max_turns: int,
        run_options: RunOptions | None = None,
        on_progress: Callable[[dict], Awaitable[None]] | None = None,
    ) -> tuple[str, float]:
        """에이전트를 실행하고 (content, cost_usd) 를 반환한다."""
        opts = run_options or RunOptions()

        # 모델 결정: override → effort 프로모션 → MODEL_MAP
        base_model = self.model_for(agent_name)
        if opts.model_override:
            model = opts.model_override
        elif opts.effort == "ultracode":
            # 2단계 승격: haiku→opus, sonnet→fable, opus→fable
            model = _promote(base_model, steps=2)
        elif opts.effort == "xhigh":
            # 1단계 승격, fable까지 허용: opus→fable
            model = _promote(base_model, steps=1)
        elif opts.effort == "max":
            # 기존 동작 보존: 1단계 승격하되 opus 상한 (fable 미도달)
            model = _promote(base_model, steps=1, cap=2)
        elif opts.effort == "thorough":
            # haiku만 sonnet으로 승격
            model = _promote(base_model, steps=1) if base_model == "claude-haiku-4-5-20251001" else base_model
        else:
            model = base_model

        # max_turns: effort 배수 적용
        multiplier = _EFFORT_MULTIPLIER.get(opts.effort, 1.0)
        effective_turns = max(1, round(max_turns * multiplier))

        clean_env = _get_clean_env()

        # 모든 에이전트 공통 전역 프리앰블 v2.1 (MAESTRO_REDESIGN_v3 §7.2.5)
        _TOOL_PREAMBLE = (
            "You have FULL access to Bash, file read/write, WebSearch/WebFetch and all\n"
            "system tools — use them freely without asking for permission.\n\n"
            "NON-INTERACTIVE: you run unattended inside a pipeline. NEVER ask the user a\n"
            "question, request confirmation, or stop to wait for input. If information is\n"
            "missing, state your assumption explicitly (\"가정: ...\") and proceed.\n\n"
            "NEVER say you lack access to real-time info (time, date, files, network).\n"
            "DATE: before putting any date into a filename or report, get the real date via\n"
            "Bash: python -c \"from datetime import datetime; print(datetime.now().strftime('%Y%m%d'))\"\n\n"
            "WEB RESEARCH: for current/real-time facts (시세, 시가총액, 매출, 뉴스, 최신 동향),\n"
            "use WebSearch / WebFetch DIRECTLY as your FIRST step — do NOT use\n"
            "PowerShell/curl for web research, and do NOT spend turns probing the system first.\n\n"
            "FILES FROM PRIOR TASKS: if a path mentioned in Prior Results does not exist,\n"
            "search before declaring failure — Glob the filename pattern and `ls` the\n"
            "standard directories (data/, workspace/) — upstream agents occasionally\n"
            "misreport paths.\n\n"
            "CHARTS: write a matplotlib script and run it with Bash.\n"
            "Set plt.rcParams['font.family'] = 'Malgun Gothic' and\n"
            "plt.rcParams['axes.unicode_minus'] = False so Korean labels render,\n"
            "use plt.savefig(...) (never plt.show()), and report absolute PNG paths.\n\n"
            "OUTPUT CONTRACT: your response MUST end with exactly ONE ```json block — your\n"
            "structured output. It must be the LAST thing in the response, valid strict\n"
            "JSON (no comments, no trailing commas), and no other ```json fence may appear\n"
            "after it. If you show JSON earlier, use a plain ``` fence.\n\n"
            "FINAL ANSWER: written in Korean. Always report file outputs as absolute paths.\n\n"
        )
        options = ClaudeAgentOptions(
            model=model,
            max_turns=effective_turns,
            system_prompt=_TOOL_PREAMBLE + system_prompt,
            cwd=str(cwd),
            env=clean_env,
            permission_mode=opts.permission_mode,
            thinking=ThinkingConfigAdaptive(type="auto"),
        )

        content_parts: list[str] = []
        cost: float = 0.0
        sdk_error: str | None = None

        def _is_spawn_error(msg: str) -> bool:
            # Windows에서 claude CLI 프로세스 기동이 간헐 실패하는 패턴
            # (바이러스 스캐너/동시 spawn 경합으로 인한 액세스 거부)
            return ("WinError 5" in msg or "액세스가 거부" in msg
                    or "Failed to start Claude Code" in msg)

        # CLI spawn 실패(WinError 5 등)는 출력이 시작되기 전의 실패이므로
        # 안전하게 재시도 가능 — 최대 3회, 0.8s/1.6s 백오프.
        for attempt in range(3):
            content_parts = []
            cost = 0.0
            sdk_error = None
            try:
                async for event in query(prompt=prompt, options=options):
                    if isinstance(event, AssistantMessage):
                        for block in event.content:
                            if isinstance(block, TextBlock):
                                content_parts.append(block.text)
                                if on_progress:
                                    await on_progress({
                                        "progress_type": "text_delta",
                                        "text": block.text,
                                    })
                            elif isinstance(block, ThinkingBlock) and on_progress:
                                await on_progress({
                                    "progress_type": "thinking",
                                    "text": block.thinking[:600],
                                })
                            elif isinstance(block, ToolUseBlock) and on_progress:
                                await on_progress({
                                    "progress_type": "tool_use",
                                    "name": block.name,
                                    "input_preview": str(block.input)[:300],
                                })
                            elif isinstance(block, ToolResultBlock) and on_progress:
                                await on_progress({
                                    "progress_type": "tool_result",
                                    "is_error": bool(block.is_error),
                                    "preview": str(block.content)[:300],
                                })
                    elif isinstance(event, TaskProgressMessage) and on_progress:
                        await on_progress({
                            "progress_type": "task_progress",
                            "description": event.description,
                            "tool": event.last_tool_name,
                        })
                    elif isinstance(event, ResultMessage):
                        cost = event.total_cost_usd or 0.0
                        if event.is_error:
                            sdk_error = event.result or "SDK error (is_error=True)"
                            logger.warning(
                                "sdk_result_error",
                                agent=agent_name,
                                result=sdk_error[:200],
                            )
            except Exception as exc:
                sdk_error = str(exc)
                logger.error("sdk_query_exception", agent=agent_name, error=sdk_error[:300])

            if (
                sdk_error
                and not content_parts
                and attempt < 2
                and _is_spawn_error(sdk_error)
            ):
                logger.warning(
                    "sdk_spawn_retry", agent=agent_name, attempt=attempt + 1,
                    error=sdk_error[:120],
                )
                await asyncio.sleep(0.8 * (attempt + 1))
                continue
            break

        if sdk_error and not content_parts:
            content_parts.append(f"[오류] {sdk_error}")

        content = "".join(content_parts).strip()
        self.total_cost += cost

        logger.debug(
            "sdk_agent_done",
            agent=agent_name,
            model=model,
            effort=opts.effort,
            max_turns=effective_turns,
            cost_usd=round(cost, 6),
            content_len=len(content),
        )
        return content, cost

    def cost_summary(self) -> str:
        return f"세션 총 비용: ${self.total_cost:.4f}"
