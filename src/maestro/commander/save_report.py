"""미션 완료 후 마크다운 리포트 저장 + 요약.

Commander.run() 마지막에 호출. self 상태 의존을 인자로 명시화해 추출.
"""

from __future__ import annotations

import asyncio
import re
from datetime import datetime
from pathlib import Path

import structlog

from ..core.claude import ClaudeClient, RunOptions
from ..core.context import summarize_result
from ..core.models import AgentResult, MissionResult

logger = structlog.get_logger()


SUMMARIZE_SYSTEM = (
    "You are a mission results summarizer. "
    "Given the results of multiple AI agents, write a concise executive summary in Korean. "
    "Include: what was accomplished, key outputs/files created, any failures, next steps."
)


def _summary_fallback(success_count: int, fail_count: int, *, failed: bool) -> str:
    """LLM 요약 불가/실패 시의 정형 요약 문구."""
    status = "실패" if failed else "완료"
    return f"임무 {status}. {success_count}개 성공, {fail_count}개 실패."


async def save_report(working_dir: Path, result: MissionResult) -> Path:
    """미션 결과를 `workspace/missions/{YYYYMMDD_HHMM}_{slug}.md`에 저장."""
    missions_dir = working_dir / "missions"
    await asyncio.to_thread(missions_dir.mkdir, exist_ok=True)

    ts = datetime.fromtimestamp(result.started_at).strftime("%Y%m%d_%H%M%S")
    slug = re.sub(r"[^\w가-힣]", "_", result.mission[:30]).strip("_")
    path = missions_dir / f"{ts}_{slug}.md"
    # 같은 초에 동일 slug 미션(동시 미션)이 겹치면 덮어쓰지 않도록 접미사 부여
    if await asyncio.to_thread(path.exists):
        n = 2
        while await asyncio.to_thread((missions_dir / f"{ts}_{slug}_{n}.md").exists):
            n += 1
        path = missions_dir / f"{ts}_{slug}_{n}.md"

    lines: list[str] = [
        f"# {result.mission}",
        "",
        f"**날짜**: {datetime.fromtimestamp(result.started_at).strftime('%Y-%m-%d %H:%M')}",
        f"**결과**: {'✅ 성공' if result.success else '❌ 실패'}",
        f"**비용**: ${result.total_cost:.4f}",
        f"**소요**: {result.duration_sec:.1f}s",
        "",
        "## 요약",
        "",
        result.summary or "",
        "",
        "## 에이전트 결과",
        "",
    ]
    for r in result.results:
        lines += [
            f"### {r.agent} ({r.task_id})",
            f"- 상태: {'✅' if r.success else '❌'}  |  소요: {r.duration_ms}ms  |  비용: ${r.cost:.4f}",
            "",
            "```",
            (r.content[:2000] + "..." if len(r.content) > 2000 else r.content),
            "```",
            "",
        ]

    content = "\n".join(lines)
    await asyncio.to_thread(path.write_text, content, "utf-8")
    logger.info("report_saved", path=str(path))
    return path


async def summarize_mission(
    client: ClaudeClient,
    working_dir: Path,
    mission: str,
    results: list[AgentResult],
) -> str:
    """미션 결과 한 단락 요약.

    속도 최적화:
    - 결과 1개(단순 미션 대부분) → LLM 호출 생략, 결과 본문을 그대로 요약으로
      사용 (CLI spawn ~8초 절감 — 전체 내용은 히스토리에 이미 보존됨)
    - 결과 2개 이상 → Haiku로 경량 요약 (기존엔 Sonnet)
    실패 시 단순 카운트 폴백.
    """
    success_count = sum(1 for r in results if r.success)
    fail_count = len(results) - success_count

    if len(results) == 1 and results[0].success:
        text = results[0].content.strip()
        return text[:600] + ("…" if len(text) > 600 else "")
    if not results or success_count == 0:
        return _summary_fallback(success_count, fail_count, failed=True)

    results_text = "\n\n".join(
        f"[{r.agent} / {r.task_id}] {'✅' if r.success else '❌'}\n"
        + summarize_result(r.content, max_chars=800)
        for r in results
    )

    prompt = (
        f"Mission: {mission}\n\n"
        f"Results ({success_count} succeeded, {fail_count} failed):\n\n"
        f"{results_text}"
    )

    try:
        summary, _ = await client.run_agent(
            agent_name="dev_orch",
            system_prompt=SUMMARIZE_SYSTEM,
            prompt=prompt,
            cwd=working_dir,
            max_turns=1,
            run_options=RunOptions(model_override="claude-haiku-4-5-20251001"),
        )
        return summary or _summary_fallback(success_count, fail_count, failed=False)
    except Exception as exc:
        logger.warning("summarize_failed", error=str(exc))
        return _summary_fallback(success_count, fail_count, failed=False)


__all__ = ["save_report", "summarize_mission", "SUMMARIZE_SYSTEM"]
