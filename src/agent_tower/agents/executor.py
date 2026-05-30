"""AgentExecutor — Claude API 호출 + 도구 루프 (Agentic Loop)."""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

import anthropic
import structlog

from ..core.claude import ClaudeClient
from ..core.context import build_agent_prompt
from ..core.models import AgentResult, MissionContext, Task
from ..tools.bash_tool import BASH_TOOL, dispatch_bash_tool
from ..tools.file_tools import FILE_TOOLS, dispatch_file_tool
from ..tools.market_tools import MARKET_TOOLS, dispatch_market_tool
from .base import AgentConfig

logger = structlog.get_logger()

# 도구 이름 → (스키마 리스트, 디스패치 함수)
_TOOL_SETS: dict[str, tuple[list[dict], Any]] = {
    "file":   (FILE_TOOLS,   dispatch_file_tool),
    "bash":   (BASH_TOOL,    dispatch_bash_tool),
    "market": (MARKET_TOOLS, dispatch_market_tool),
}


def _build_tools(tool_names: list[str]) -> list[dict]:
    tools: list[dict] = []
    for name in tool_names:
        if name in _TOOL_SETS:
            tools.extend(_TOOL_SETS[name][0])
    return tools


async def _dispatch(tool_name: str, tool_input: dict, working_dir: Path) -> str:
    for _name, (schemas, fn) in _TOOL_SETS.items():
        if any(s["name"] == tool_name for s in schemas):
            # bash_tool은 async, file/market은 sync
            if _name == "bash":
                return await fn(tool_name, tool_input, working_dir)
            return fn(tool_name, tool_input, working_dir)
    return f"[오류] 등록되지 않은 도구: {tool_name}"


class AgentExecutor:
    """단일 에이전트를 Claude API로 실행 (도구 루프 포함)."""

    def __init__(self, client: ClaudeClient) -> None:
        self._client = client

    async def run(
        self,
        config: AgentConfig,
        task: Task,
        context: MissionContext,
        working_dir: Path,
    ) -> AgentResult:
        tools = _build_tools(config.tool_names)
        prompt = build_agent_prompt(task, context, working_dir)
        messages: list[dict[str, Any]] = [{"role": "user", "content": prompt}]

        t0 = time.monotonic()
        artifacts: list[str] = []

        logger.info("agent_start", agent=config.name, task_id=task.id)

        for turn in range(1, config.max_turns + 1):
            response = await self._client.create(
                agent_name=config.name,
                system=config.system_prompt,
                messages=messages,
                tools=tools or None,
                max_tokens=config.max_tokens,
            )

            stop = response.stop_reason

            if stop == "end_turn":
                content = self._client.extract_text(response)
                duration_ms = int((time.monotonic() - t0) * 1000)
                logger.info(
                    "agent_done",
                    agent=config.name,
                    task_id=task.id,
                    turns=turn,
                    duration_ms=duration_ms,
                )
                return AgentResult(
                    task_id=task.id,
                    agent=config.name,
                    content=content,
                    success=True,
                    duration_ms=duration_ms,
                    artifacts=artifacts,
                )

            if stop == "tool_use":
                tool_uses = self._client.extract_tool_uses(response)
                tool_results: list[dict[str, Any]] = []

                for tu in tool_uses:
                    logger.debug("tool_call", agent=config.name, tool=tu.name)
                    result_text = await _dispatch(tu.name, tu.input, working_dir)

                    # write_file 결과에서 저장된 파일 경로 추적
                    if tu.name == "write_file" and "저장 완료" in result_text:
                        path_str = tu.input.get("path", "")
                        if path_str:
                            artifacts.append(path_str)

                    tool_results.append({
                        "type": "tool_result",
                        "tool_use_id": tu.id,
                        "content": result_text,
                    })

                messages.append({"role": "assistant", "content": response.content})
                messages.append({"role": "user",      "content": tool_results})
                continue

            # max_tokens 도달 또는 예상치 못한 stop_reason
            logger.warning("agent_unexpected_stop", agent=config.name, stop=stop)
            break

        duration_ms = int((time.monotonic() - t0) * 1000)
        return AgentResult(
            task_id=task.id,
            agent=config.name,
            content=f"max_turns({config.max_turns}) 초과 또는 예상치 못한 종료",
            success=False,
            duration_ms=duration_ms,
            artifacts=artifacts,
        )
