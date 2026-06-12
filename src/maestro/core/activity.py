"""실행 중 에이전트 글로벌 레지스트리.

입력 경로(웹 탭·텔레그램·예약 스케줄러·단발 실행)와 무관하게 지금 이 프로세스에서
실제로 돌고 있는 에이전트를 추적한다. 프런트가 GET /api/stats/active 를 폴링해
대시보드 오피스·헤더 상태바를 외부發 미션과도 동기화하는 데 쓴다.

단일 asyncio 이벤트 루프에서만 호출되므로 락 불필요.
"""

from __future__ import annotations

_active: dict[str, int] = {}  # agent name → 동시 실행 카운트


def agent_started(name: str) -> None:
    _active[name] = _active.get(name, 0) + 1


def agent_finished(name: str) -> None:
    n = _active.get(name, 0) - 1
    if n <= 0:
        _active.pop(name, None)
    else:
        _active[name] = n


def active_agents() -> list[str]:
    return sorted(_active)


__all__ = ["agent_started", "agent_finished", "active_agents"]
