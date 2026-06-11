"""MissionContext 직렬화 — 에이전트 프롬프트 생성 시 최소 컨텍스트만 포함."""

from __future__ import annotations

import json
from pathlib import Path

from .models import MissionContext, Task


def build_agent_prompt(
    task: Task,
    context: MissionContext,
    working_dir: Path,
) -> str:
    """에이전트에게 전달할 사용자 프롬프트를 조립한다.

    구조화 출력(structured_output)이 있으면 raw text 대신 JSON으로 전달해
    다운스트림 에이전트가 정확한 정보를 받도록 한다.
    """
    lines: list[str] = []

    lines.append(f"## Task\n{task.description}")
    lines.append(f"\n## Working Directory\n{working_dir}")

    prior = context.get_context_for(task)
    if prior:
        lines.append("\n## Prior Results (relevant to your task)")
        for key, data in prior.items():
            lines.append(f"\n### {key}")
            structured = data.get("structured_output")
            if structured:
                # 구조화 출력 우선 — 더 정밀한 컨텍스트
                lines.append(
                    "```json\n"
                    + json.dumps(structured, ensure_ascii=False, indent=2)
                    + "\n```"
                )
            else:
                # 구조화 출력 없으면 raw text (최대 3000자)
                lines.append(data["content"][:3000])
                if data.get("artifacts"):
                    lines.append("Generated files: " + ", ".join(data["artifacts"]))

    return "\n".join(lines)


def summarize_result(content: str, max_chars: int = 2000) -> str:
    """긴 결과를 다음 에이전트에 넘길 때 요약 자르기."""
    if len(content) <= max_chars:
        return content
    return content[:max_chars] + "\n...(truncated)"
