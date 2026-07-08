"""LLM 클라이언트: 모델 라우팅 + 비용 추적.

공급자는 마스터 파일(config/master.env)의 LLM_PROVIDER가 결정한다:
- claude_cli(기본): claude-agent-sdk MAX CLI subprocess — API 과금 없음
- internal: 사내 LLM API (core/internal_llm.py — OpenAI 호환 HTTP)
호출부(commander/routes/executor)는 공급자와 무관하게 ClaudeClient만 쓴다.
"""

from __future__ import annotations

import asyncio
import os
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path

import structlog

from . import config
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

# ── 전역 서브프로세스 상한 ──────────────────────────────────────────────────────
# 각 에이전트 실행은 `claude` CLI(node) 서브프로세스를 1개 띄운다. 동시 미션 ×
# 미션 내부 phase 병렬(asyncio.gather)이 곱해지면 수십 개가 동시에 떠 저사양(8GB)
# RAM을 초과 → OOM으로 백엔드가 강제 종료된다. 미션 단위 세마포어(mission_runner)
# 와 별개로, **전체 동시 CLI 서브프로세스 개수**를 전역에서 직접 제한한다.
# 오케스트레이터는 자식을 직접 안고 실행하지 않고(완료 후 commander가 확장) 슬롯을
# 점유한 채 자식 슬롯을 기다리지 않으므로 데드락 없음.
# internal 공급자도 같은 세마포어를 공유해 사내 게이트웨이 동시 호출을 제한한다.
_MAX_CONCURRENT_AGENTS = 0
_agent_semaphore: asyncio.Semaphore | None = None


def _get_agent_semaphore() -> asyncio.Semaphore:
    """이벤트 루프 안에서 lazy init — 첫 에이전트 실행 시 마스터 설정을 읽는다."""
    global _agent_semaphore, _MAX_CONCURRENT_AGENTS
    if _agent_semaphore is None:
        _MAX_CONCURRENT_AGENTS = config.max_concurrent_agents()
        _agent_semaphore = asyncio.Semaphore(_MAX_CONCURRENT_AGENTS)
    return _agent_semaphore


# ── RunOptions ────────────────────────────────────────────────────────────────

@dataclass
class RunOptions:
    """미션 실행 옵션 (모델 오버라이드, Effort 레벨, 권한 모드).

    effort는 모델을 바꾸지 않고 thinking/턴 깊이(max_turns 배수)만 조절한다.
    모델은 역할별 MODEL_MAP(또는 model_override)이 결정 — effort와 분리.
    """
    model_override: str | None = None
    effort: str = "ultracode"             # 기본 최대 — "balanced"|"thorough"|"max"|"xhigh"|"ultracode"
    permission_mode: str = "bypassPermissions"  # "bypassPermissions" | "acceptEdits" | "plan" | "default"


# ── Effort 배수 (max_turns·thinking 깊이) ──────────────────────────────────────
# 모델 승격과 분리: effort는 깊이만 키우고 모델은 역할별로 유지한다.

_EFFORT_MULTIPLIER: dict[str, float] = {
    "balanced":  1.0,
    "thorough":  1.5,
    "max":       2.0,
    "xhigh":     2.5,
    "ultracode": 3.0,
}

# ── 모델 라우팅 테이블 (역할별 3-티어 배분) ─────────────────────────────────────

# 모델 티어 상수 — 표기 표준형(검증된 문자열).
#   opus  : 고난도 추론·합성·리스크 판단·코드 리뷰·전략/백테스트·복잡한 오케스트레이션
#   sonnet: 일반 작성·조사·도메인 Q&A·데이터 분석·라우팅·코드 생성 등 중간 난이도
#   haiku : 단순 포맷팅·요약·데이터 ETL·경량 유틸성 작업
# 배분 근거(2026-06-17, Claude 5x 플랜 전환): 역할 난이도 × 호출 빈도 × 실패 영향도.
# 개별 조정은 ADMIN 에이전트 설정 오버라이드(agent_settings)로 언제든 가능 —
# 이 표는 '역할별 기본 모델'(_DEFAULT_MODEL 스냅샷의 원천)일 뿐이다.
# 비-fast 실행 에이전트는 이 표를, fast 경로 단일 에이전트는 router.classify() 모델을 쓴다.
_OPUS = "claude-opus-4-8"
_SONNET = "claude-sonnet-4-6"
_HAIKU = "claude-haiku-4-5-20251001"

MODEL_MAP: dict[str, str] = {
    # 내부 엔진/유틸 (registry 28종 외 — 기존 정책 유지)
    "commander":    _OPUS,   # 실행 총괄 — 보수적으로 opus 유지
    "study_analyst": _OPUS,  # 메모리북 분석 — 최신 Opus
    # 라우팅 계층 — 분류 작업, 전 미션 고빈도 → sonnet (중간 난이도)
    "mission_router": _SONNET,
    # 오케스트레이터 — 계획/분해는 미션 전체를 좌우하는 최고 레버리지 → opus
    "general_orch": _OPUS,
    "dev_orch":     _OPUS,
    "invest_orch":  _OPUS,
    "wealth_orch":  _OPUS,
    # general 도메인 워커 — 작성·조사·Q&A·데이터·결정은 중간 난이도 → sonnet
    "general":      _SONNET,   # fast-path 단독 처리(고빈도) + 잡무 워커
    "researcher":   _SONNET,
    "writer":       _SONNET,
    "data_analyst":     _SONNET,
    "domain_expert":    _SONNET,   # 전 분야 Q&A (高 stakes는 ADMIN 오버라이드로 opus 승격 권장)
    "decision_planner": _SONNET,
    # dev 워커 — 코드 생성은 sonnet 강점, 품질 게이트는 code_reviewer(opus)가 담당
    "backend":      _SONNET,
    "frontend":     _SONNET,
    "database":     _SONNET,
    "tester":       _SONNET,
    "code_reviewer": _OPUS,    # 보안·버그·성능 심층 리뷰 → opus
    "devops":       _HAIKU,    # 템플릿형 Docker/실행 스크립트, 저빈도·critical:false → haiku
    "docs_writer":  _HAIKU,    # 코드 기반 문서/요약, critical:false → haiku
    # invest 워커
    "strategy":     _OPUS,     # 룩어헤드 없는 벡터화 퀀트 전략 설계 → opus
    "backtester":   _OPUS,     # 비용·지표 정합성이 리스크 게이트로 직결 → opus
    "risk_manager": _OPUS,     # APPROVED/REJECTED 판정 게이트(재설계 트리거) → opus
    "equity_analyst":    _OPUS,    # 펀더멘털·밸류에이션 합성 → opus
    "technical_analyst": _SONNET,  # 지표/레벨은 알고리즘 계산 중심 → sonnet
    "reporter":     _OPUS,     # 상충 입력 합성 + 최종 사용자 리포트 → opus
    "market_data":  _HAIKU,    # OHLCV 수집·정제·저장(분석 無), 순수 ETL → haiku
    # wealth 워커 — 시뮬레이션·배분·세제 설명은 중간 난이도(파이썬 계산 동반) → sonnet
    "budget_planner":    _SONNET,
    "portfolio_manager": _SONNET,
    "tax_advisor":  _SONNET,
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
        return MODEL_MAP.get(agent_name, "claude-opus-4-8")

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

        # 모델 결정: override가 있으면 그것, 없으면 역할별 MODEL_MAP.
        # effort는 모델을 승격하지 않는다(역할별 모델 유지) — 깊이만 아래 배수로 조절.
        model = opts.model_override or self.model_for(agent_name)

        # ── 사내 API 경로 (LLM_PROVIDER=internal) ────────────────────────────
        # 연결 정보는 전부 마스터 파일(core/config.py) 경유. CLI subprocess 없이
        # HTTP 호출하되, 동시 호출 상한은 아래 CLI 경로와 같은 세마포어를 공유한다.
        if config.llm_provider() == "internal":
            from .internal_llm import run_internal_agent

            sem = _get_agent_semaphore()
            if sem.locked():
                logger.info("agent_waiting_internal_slot", agent=agent_name,
                            max_agents=_MAX_CONCURRENT_AGENTS)
            async with sem:
                content, cost = await run_internal_agent(
                    agent_name=agent_name,
                    model=config.internal_model_for(model),
                    system_prompt=system_prompt,
                    prompt=prompt,
                    on_progress=on_progress,
                )
            self.total_cost += cost
            return content, cost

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
        # 전역 세마포어로 동시 CLI 서브프로세스 수를 제한(저사양 RAM OOM 방지).
        sem = _get_agent_semaphore()
        if sem.locked():
            logger.info("agent_subprocess_waiting", agent=agent_name,
                        max_agents=_MAX_CONCURRENT_AGENTS)
        async with sem:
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
