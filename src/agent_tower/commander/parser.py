"""MissionParser: 자연어 임무 → TaskGraph (claude-opus-4-7 + extended thinking)."""

from __future__ import annotations

import json
import re

import structlog

from ..core.claude import ClaudeClient
from ..core.models import Task, TaskGraph

logger = structlog.get_logger()

_SYSTEM = """You are an expert AI mission planner for a personal developer and quant investor.

Available agents:
  DEV domain:    frontend, backend, database, devops, tester
  INVEST domain: market_data, strategy, backtester, risk_manager, reporter

Your job: Parse the user's mission into a structured TaskGraph JSON.

Rules:
1. Tasks within the SAME phase list run IN PARALLEL
2. Different phases run SEQUENTIALLY (phase[0] completes before phase[1] starts)
3. Group truly independent tasks in the same phase to maximize parallelism
4. risk_manager MUST always have critical: true
5. market_data and strategy can often run in parallel (same phase)
6. backtester depends on both market_data AND strategy
7. reporter is always last and critical: false
8. For pure dev missions: use only dev agents
9. For pure invest missions: use only invest agents
10. For hybrid missions: invest phases first, then dev phases (dev uses invest output)

context_keys: list of task IDs whose output this task needs (only list what's truly needed)

Output ONLY valid JSON with this exact structure:
{
  "phases": [
    [
      {
        "id": "unique_task_id",
        "agent": "agent_name",
        "description": "specific, actionable description for the agent",
        "depends_on": [],
        "context_keys": [],
        "critical": true
      }
    ]
  ]
}

Example for "RSI backtest then REST API":
{
  "phases": [
    [
      {"id": "data_1", "agent": "market_data", "description": "...", "depends_on": [], "context_keys": [], "critical": true},
      {"id": "strat_1", "agent": "strategy", "description": "...", "depends_on": [], "context_keys": [], "critical": true}
    ],
    [
      {"id": "bt_1", "agent": "backtester", "description": "...", "depends_on": ["data_1", "strat_1"], "context_keys": ["data_1", "strat_1"], "critical": true}
    ],
    [
      {"id": "risk_1", "agent": "risk_manager", "description": "...", "depends_on": ["bt_1"], "context_keys": ["bt_1"], "critical": true}
    ],
    [
      {"id": "db_1", "agent": "database", "description": "...", "depends_on": ["risk_1"], "context_keys": ["bt_1"], "critical": true},
      {"id": "api_1", "agent": "backend", "description": "...", "depends_on": ["risk_1"], "context_keys": ["bt_1"], "critical": true}
    ],
    [
      {"id": "test_1", "agent": "tester", "description": "...", "depends_on": ["db_1", "api_1"], "context_keys": ["api_1"], "critical": false},
      {"id": "rep_1", "agent": "reporter", "description": "...", "depends_on": ["risk_1"], "context_keys": ["bt_1", "risk_1"], "critical": false}
    ]
  ]
}
"""


class MissionParser:
    def __init__(self, client: ClaudeClient) -> None:
        self._client = client

    async def parse(self, mission: str) -> TaskGraph:
        logger.info("parsing_mission", mission=mission[:100])

        response = await self._client.create(
            agent_name="commander",
            system=_SYSTEM,
            messages=[{"role": "user", "content": f"Mission: {mission}"}],
            max_tokens=4096,
        )

        raw = self._client.extract_text(response)

        # JSON 블록 추출 (```json ... ``` 또는 순수 JSON)
        json_match = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", raw, re.DOTALL)
        json_str = json_match.group(1) if json_match else raw.strip()

        # 순수 JSON이 아닐 경우 첫 번째 { ... } 블록 추출
        if not json_str.startswith("{"):
            brace_match = re.search(r"\{.*\}", json_str, re.DOTALL)
            if brace_match:
                json_str = brace_match.group(0)

        try:
            data = json.loads(json_str)
        except json.JSONDecodeError as exc:
            logger.error("parse_json_failed", error=str(exc), raw=raw[:500])
            # 파싱 실패 시 단일 태스크 fallback
            return TaskGraph(
                mission=mission,
                phases=[[Task(
                    id="fallback_1",
                    agent="backend",
                    description=mission,
                    depends_on=[],
                    context_keys=[],
                    critical=True,
                )]],
            )

        phases: list[list[Task]] = []
        for phase_data in data.get("phases", []):
            phase: list[Task] = []
            for t in phase_data:
                phase.append(Task(
                    id=t["id"],
                    agent=t["agent"],
                    description=t["description"],
                    depends_on=t.get("depends_on", []),
                    context_keys=t.get("context_keys", []),
                    critical=t.get("critical", True),
                ))
            if phase:
                phases.append(phase)

        graph = TaskGraph(mission=mission, phases=phases)
        logger.info(
            "mission_parsed",
            phases=len(phases),
            total_tasks=len(graph.all_tasks()),
        )
        return graph
