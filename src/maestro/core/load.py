"""인터랙티브 '검색' 작업 부하 — 채팅 미션 + 메모리북 분석을 합산해 동시 실행을 제한한다.

채팅(미션 러너 세마포어)과 메모리북 분석(별도 경로)이 따로 돌아 합산이 안 되던 문제를
해결: 둘을 합쳐 동시 N개(기본 미션 동시성과 동일)까지만 허용하고, 초과 시 호출 측이
사용자에게 '용량 초과' 알림을 띄운다. 단일 asyncio 루프에서만 호출되어 락 불필요.
"""

from __future__ import annotations

_mb_inflight: int = 0  # 진행 중인 메모리북 분석 수


def mb_started() -> None:
    global _mb_inflight
    _mb_inflight += 1


def mb_finished() -> None:
    global _mb_inflight
    _mb_inflight = max(0, _mb_inflight - 1)


def mb_inflight() -> int:
    return _mb_inflight


__all__ = ["mb_started", "mb_finished", "mb_inflight"]
