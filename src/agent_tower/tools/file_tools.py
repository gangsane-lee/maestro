"""File operation tools: Read, Write, Edit, Glob, Grep."""

from __future__ import annotations

import fnmatch
import re
from pathlib import Path
from typing import Any


# ── 도구 스키마 (Anthropic tool_use 형식) ────────────────────────────────────

FILE_TOOLS: list[dict[str, Any]] = [
    {
        "name": "read_file",
        "description": "파일 내용을 읽어서 반환합니다.",
        "input_schema": {
            "type": "object",
            "properties": {
                "path": {"type": "string", "description": "읽을 파일 경로 (working_dir 기준)"},
                "offset": {"type": "integer", "description": "시작 줄 번호 (1-based, 기본 1)"},
                "limit": {"type": "integer", "description": "읽을 최대 줄 수 (기본 200)"},
            },
            "required": ["path"],
        },
    },
    {
        "name": "write_file",
        "description": "파일에 내용을 씁니다 (덮어쓰기). 디렉토리가 없으면 자동 생성합니다.",
        "input_schema": {
            "type": "object",
            "properties": {
                "path":    {"type": "string", "description": "쓸 파일 경로"},
                "content": {"type": "string", "description": "파일 내용"},
            },
            "required": ["path", "content"],
        },
    },
    {
        "name": "edit_file",
        "description": "파일에서 old_string을 new_string으로 교체합니다.",
        "input_schema": {
            "type": "object",
            "properties": {
                "path":       {"type": "string"},
                "old_string": {"type": "string", "description": "교체할 기존 텍스트"},
                "new_string": {"type": "string", "description": "새 텍스트"},
            },
            "required": ["path", "old_string", "new_string"],
        },
    },
    {
        "name": "glob_files",
        "description": "패턴과 일치하는 파일 목록을 반환합니다.",
        "input_schema": {
            "type": "object",
            "properties": {
                "pattern": {"type": "string", "description": "glob 패턴 (예: **/*.py)"},
            },
            "required": ["pattern"],
        },
    },
    {
        "name": "grep_files",
        "description": "파일에서 정규식 패턴을 검색하고 일치하는 줄을 반환합니다.",
        "input_schema": {
            "type": "object",
            "properties": {
                "pattern":   {"type": "string", "description": "정규식 패턴"},
                "file_glob": {"type": "string", "description": "검색할 파일 패턴 (기본: **/*.py)"},
            },
            "required": ["pattern"],
        },
    },
]


# ── 도구 실행 함수 ────────────────────────────────────────────────────────────

def _resolve(path: str, working_dir: Path) -> Path:
    p = Path(path)
    if not p.is_absolute():
        p = working_dir / p
    # 경로 탈출 방지
    resolved = p.resolve()
    wd_resolved = working_dir.resolve()
    if not str(resolved).startswith(str(wd_resolved)):
        raise PermissionError(f"경로 탈출 시도 차단: {path}")
    return resolved


def _read_file(path: str, working_dir: Path, offset: int = 1, limit: int = 200) -> str:
    p = _resolve(path, working_dir)
    if not p.exists():
        return f"[오류] 파일 없음: {path}"
    lines = p.read_text(encoding="utf-8", errors="replace").splitlines()
    start = max(0, offset - 1)
    end = start + limit
    numbered = [f"{i+start+1}\t{line}" for i, line in enumerate(lines[start:end])]
    result = "\n".join(numbered)
    if end < len(lines):
        result += f"\n...(총 {len(lines)}줄, {end - start}줄 표시)"
    return result


def _write_file(path: str, content: str, working_dir: Path) -> str:
    p = _resolve(path, working_dir)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(content, encoding="utf-8")
    return f"파일 저장 완료: {path} ({len(content)} chars)"


def _edit_file(path: str, old_string: str, new_string: str, working_dir: Path) -> str:
    p = _resolve(path, working_dir)
    if not p.exists():
        return f"[오류] 파일 없음: {path}"
    original = p.read_text(encoding="utf-8")
    if old_string not in original:
        return f"[오류] old_string을 파일에서 찾을 수 없음: {path}"
    count = original.count(old_string)
    if count > 1:
        return f"[오류] old_string이 {count}회 발견됨. 더 구체적인 문자열을 사용하세요."
    updated = original.replace(old_string, new_string, 1)
    p.write_text(updated, encoding="utf-8")
    return f"수정 완료: {path}"


def _glob_files(pattern: str, working_dir: Path) -> str:
    matches = sorted(working_dir.glob(pattern))
    if not matches:
        return f"패턴 '{pattern}'에 일치하는 파일 없음"
    lines = [str(m.relative_to(working_dir)) for m in matches[:100]]
    return "\n".join(lines)


def _grep_files(pattern: str, file_glob: str, working_dir: Path) -> str:
    regex = re.compile(pattern)
    results: list[str] = []
    for p in working_dir.glob(file_glob or "**/*.py"):
        if not p.is_file():
            continue
        try:
            text = p.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for lineno, line in enumerate(text.splitlines(), 1):
            if regex.search(line):
                results.append(f"{p.relative_to(working_dir)}:{lineno}  {line.rstrip()}")
                if len(results) >= 200:
                    results.append("...(결과 200개 초과, 잘림)")
                    return "\n".join(results)
    return "\n".join(results) if results else f"'{pattern}' 검색 결과 없음"


def dispatch_file_tool(
    tool_name: str, tool_input: dict[str, Any], working_dir: Path
) -> str:
    try:
        if tool_name == "read_file":
            return _read_file(
                tool_input["path"], working_dir,
                offset=tool_input.get("offset", 1),
                limit=tool_input.get("limit", 200),
            )
        if tool_name == "write_file":
            return _write_file(tool_input["path"], tool_input["content"], working_dir)
        if tool_name == "edit_file":
            return _edit_file(
                tool_input["path"], tool_input["old_string"], tool_input["new_string"], working_dir
            )
        if tool_name == "glob_files":
            return _glob_files(tool_input["pattern"], working_dir)
        if tool_name == "grep_files":
            return _grep_files(
                tool_input["pattern"], tool_input.get("file_glob", "**/*.py"), working_dir
            )
    except Exception as exc:
        return f"[도구 오류] {tool_name}: {exc}"
    return f"[오류] 알 수 없는 도구: {tool_name}"
