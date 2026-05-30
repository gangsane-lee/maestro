"""MissionContext 직렬화 — 에이전트 프롬프트 생성 시 최소 컨텍스트만 포함."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from .models import MissionContext, Task


def build_agent_prompt(
    task: Task,
    context: MissionContext,
    working_dir: Path,
) -> str:
    """에이전트에게 전달할 사용자 프롬프트를 조립한다.

    최소 컨텍스트 원칙:
      - task.description (필수)
      - task.context_keys에 명시된 이전 결과만 (파일 경로 or 요약)
      - working_dir
    """
    lines: list[str] = []

    lines.append(f"## Task\n{task.description}")
    lines.append(f"\n## Working Directory\n{working_dir}")

    prior = context.get_context_for(task)
    if prior:
        lines.append("\n## Prior Results (relevant to your task)")
        for key, data in prior.items():
            lines.append(f"\n### {key}")
            lines.append(data["content"][:3000])  # 너무 길면 잘라냄
            if data["artifacts"]:
                lines.append("Generated files: " + ", ".join(data["artifacts"]))

    return "\n".join(lines)


def summarize_result(content: str, max_chars: int = 2000) -> str:
    """긴 결과를 다음 에이전트에 넘길 때 요약 자르기."""
    if len(content) <= max_chars:
        return content
    return content[:max_chars] + "\n...(truncated)"
