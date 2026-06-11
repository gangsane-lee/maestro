"""안전한 Bash 실행 도구 (화이트리스트 기반)."""

from __future__ import annotations

import asyncio
import shlex
from pathlib import Path
from typing import Any

# 허용 명령어 접두사 (화이트리스트)
ALLOWED_COMMANDS: frozenset[str] = frozenset({
    "python", "python3", "pip", "pip3",
    "pytest", "black", "isort", "mypy", "flake8",
    "poetry",
    "git",
    "ls", "dir", "cat", "type",
    "mkdir", "cp", "mv", "rm",
    "echo", "pwd", "cd",
    "curl", "wget",
    "docker", "docker-compose",
    "uvicorn", "gunicorn",
    "node", "npm", "npx",
})

# 절대 허용 안 되는 패턴
BLOCKED_PATTERNS: tuple[str, ...] = (
    "rm -rf /",
    "sudo",
    "su ",
    "> /dev/",
    "format ",
    "deltree",
    ":(){:|:&};:",  # fork bomb
)

TIMEOUT_SECONDS: int = 120

# 복합 명령어 우회 방지 (& | ; ` $ 등 쉘 메타문자)
_DANGEROUS_CHARS: frozenset[str] = frozenset({"&", "|", ";", "`", "$"})


BASH_TOOL: list[dict[str, Any]] = [
    {
        "name": "run_bash",
        "description": (
            "쉘 명령어를 실행하고 stdout/stderr를 반환합니다. "
            "Python 스크립트 실행, 패키지 설치, 테스트 실행 등에 사용합니다."
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "command": {
                    "type": "string",
                    "description": "실행할 명령어",
                },
                "timeout": {
                    "type": "integer",
                    "description": f"타임아웃 초 (기본 {TIMEOUT_SECONDS})",
                },
            },
            "required": ["command"],
        },
    }
]


def _is_allowed(command: str) -> bool:
    cmd = command.strip()
    # 차단 패턴 검사
    for pattern in BLOCKED_PATTERNS:
        if pattern in cmd:
            return False
    # 쉘 메타문자 차단 (복합 명령어 우회 방지)
    if any(c in cmd for c in _DANGEROUS_CHARS):
        return False
    # 첫 번째 토큰이 화이트리스트에 있는지 확인
    try:
        tokens = shlex.split(cmd)
    except ValueError:
        return False
    if not tokens:
        return False
    first = Path(tokens[0]).name.lower()  # 경로가 포함된 경우 basename만
    return first in ALLOWED_COMMANDS


async def dispatch_bash_tool(
    tool_name: str, tool_input: dict[str, Any], working_dir: Path
) -> str:
    if tool_name != "run_bash":
        return f"[오류] 알 수 없는 도구: {tool_name}"

    command: str = tool_input.get("command", "").strip()
    timeout: int = int(tool_input.get("timeout", TIMEOUT_SECONDS))

    if not command:
        return "[오류] 명령어가 비어있음"

    if not _is_allowed(command):
        return (
            f"[보안] 차단된 명령어: '{command}'\n"
            f"허용 명령어: {', '.join(sorted(ALLOWED_COMMANDS))}"
        )

    try:
        proc = await asyncio.create_subprocess_shell(
            command,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            cwd=str(working_dir),
        )
        stdout, stderr = await asyncio.wait_for(
            proc.communicate(), timeout=float(timeout)
        )
        out = stdout.decode("utf-8", errors="replace").strip()
        err = stderr.decode("utf-8", errors="replace").strip()

        result_parts: list[str] = []
        if out:
            result_parts.append(out)
        if err:
            result_parts.append(f"[stderr]\n{err}")
        result_parts.append(f"[exit code: {proc.returncode}]")
        return "\n".join(result_parts)

    except asyncio.TimeoutError:
        return f"[타임아웃] {timeout}초 초과: {command}"
    except Exception as exc:
        return f"[실행 오류] {exc}"
