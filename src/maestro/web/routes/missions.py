"""미션 REST 엔드포인트 + WebSocket 스트리밍."""

from __future__ import annotations

import asyncio
import time as _time
import traceback
from pathlib import Path
from typing import Annotated

import structlog
from fastapi import APIRouter, HTTPException, Query, WebSocket, WebSocketDisconnect

from ...commander.commander import Commander
from ...core.bus import InProcessMessageBus
from ...core.claude import ClaudeClient, RunOptions
from ...core.storage import MissionStorage
from ..ws_forwarder import make_ws_forwarder
from ..schemas import (
    MissionDetailSchema,
    MissionRequest,
    MissionStartResponse,
    MissionSummarySchema,
    MissionTraceSchema,
)
from ..mission_runner import (
    insert_draft_if_possible,
    issue_mission_id,
    new_trace_id,
    search_cap,
    search_load,
    spawn_mission,
)
from ..ws import cancel_task, cleanup, create_queue, get_queue, manager
from ._utils import resolve_working_dir

logger = structlog.get_logger()

router = APIRouter(prefix="/api/missions", tags=["missions"])

# 앱 시작 시 main.py에서 주입
_storage: MissionStorage | None = None
_client: ClaudeClient | None = None
_default_workspace: Path = Path.cwd()


def init(storage: MissionStorage, client: ClaudeClient, workspace: Path) -> None:
    global _storage, _client, _default_workspace
    _storage = storage
    _client = client
    _default_workspace = workspace


async def _run_mission_bg(
    mission_id: str,
    mission: str,
    working_dir: Path,
    queue: asyncio.Queue,
    run_options: RunOptions | None = None,
    db_id: int | None = None,
    trace_id: str | None = None,
    source: str = "web",
    display_mission: str = "",
) -> None:
    assert _client and _storage

    started_at = _time.time()

    # Phase 2: 미션별 in-process bus + WSForwarder subscriber.
    # 기존 on_event(queue.put) 콜백은 deprecated이지만 일시적으로 None — bus가 모두 처리.
    bus = InProcessMessageBus()
    unsubscribe = bus.subscribe_all(make_ws_forwarder(queue))

    # 비상용 fallback emit (예외 경로에서 직접 발송 — bus 없이 큐에 직접 넣음).
    async def emit_fallback(event: dict) -> None:
        await queue.put(event)

    commander = Commander(_client, working_dir, bus=bus)
    try:
        result = await commander.run(mission, on_event=None, run_options=run_options)

        # Phase 3: 각 AgentResult의 trace/span을 DB row dict로 펼침.
        result_rows = [
            {
                "task_id": r.task_id,
                "agent": r.agent,
                "success": r.success,
                "cost": r.cost,
                "duration_ms": r.duration_ms,
                "content": r.content,
                "artifacts": r.artifacts,
                "trace_id": r.trace_id,
                "span_id": r.span_id,
                "parent_task_id": r.parent_task_id,
                "started_at": r.started_at,
            }
            for r in result.results
        ]

        if source == "telegram":
            try:
                status = "✅ 완료" if result.success else "❌ 실패"
                await _storage.notify(
                    "chat", f"채팅 미션 {status}",
                    (display_mission or mission)[:140], ref=f"mission:{db_id or ''}")
            except Exception as exc:
                logger.debug("chat_notify_failed", error=str(exc)[:120])

        if db_id is not None:
            await _storage.complete_mission(
                db_id=db_id,
                ended_at=result.ended_at,
                success=result.success,
                total_cost=result.total_cost,
                summary=result.summary,
                results=result_rows,
            )
            # Phase 6: OTel export — OTEL_EXPORTER_OTLP_ENDPOINT 설정 시에만 동작
            from ...core.otel_export import maybe_export_trace
            asyncio.create_task(maybe_export_trace(
                mission=mission, trace_id=trace_id,
                started_at=result.started_at, ended_at=result.ended_at,
                success=result.success, results=result_rows,
            ))
        else:
            await _storage.save_mission(
                mission=mission,
                started_at=result.started_at,
                ended_at=result.ended_at,
                success=result.success,
                total_cost=result.total_cost,
                summary=result.summary,
                results=result_rows,
                trace_id=trace_id,
            )

    except asyncio.CancelledError:
        await emit_fallback({"type": "cancelled"})
        try:
            if db_id is not None:
                await _storage.complete_mission(
                    db_id=db_id, ended_at=_time.time(),
                    success=False, total_cost=0.0, summary="취소됨", results=[],
                )
            else:
                await _storage.save_mission(
                    mission=mission, started_at=started_at, ended_at=_time.time(),
                    success=False, total_cost=0.0, summary="취소됨", results=[],
                )
        except Exception as exc:
            logger.warning("mission_cancel_persist_failed", error=str(exc)[:200])
    except Exception as exc:
        logger.error("mission_bg_error", error=str(exc), error_type=type(exc).__name__, traceback=traceback.format_exc())
        await emit_fallback({"type": "error", "message": f"{type(exc).__name__}: {exc}"})
        try:
            if db_id is not None:
                await _storage.complete_mission(
                    db_id=db_id, ended_at=_time.time(),
                    success=False, total_cost=0.0, summary=f"오류: {exc}", results=[],
                )
            else:
                await _storage.save_mission(
                    mission=mission, started_at=started_at, ended_at=_time.time(),
                    success=False, total_cost=0.0, summary=f"오류: {exc}", results=[],
                )
        except Exception as persist_exc:
            logger.warning("mission_error_persist_failed", error=str(persist_exc)[:200])
    finally:
        try:
            unsubscribe()
        except Exception as exc:
            logger.debug("mission_unsubscribe_failed", error=str(exc)[:120])
        cleanup(mission_id)


@router.post("", response_model=MissionStartResponse)
async def start_mission(req: MissionRequest) -> MissionStartResponse:
    assert _client and _storage
    started_at = _time.time()

    # 웹 채팅 검색은 채팅+메모리북 합산 동시성 제한 — 초과 시 차단(불가 알림).
    # 텔레그램·예약은 비동기 큐라 차단하지 않고 대기 처리한다.
    if req.source == "web":
        cap = search_cap()
        if search_load() >= cap:
            raise HTTPException(
                status_code=429,
                detail=f"검색 용량 초과 — 채팅·메모리북 분석을 합쳐 최대 {cap}개까지 동시에 가능합니다. 진행 중인 작업이 끝나면 다시 시도하세요.")

    # mission_id + trace_id 발급
    mission_id = issue_mission_id()
    trace_id = new_trace_id()

    working_dir = resolve_working_dir(req.working_dir, _default_workspace)

    # 미션 시작 즉시 DB에 draft 삽입 (실패해도 진행) — Phase 3: trace_id, v4: source, v5: working_dir
    db_id = await insert_draft_if_possible(
        _storage,
        # 히스토리에는 사용자 입력만 저장 — 텔레그램은 맥락 주입본(req.mission) 대신
        # display_mission(원본 입력)을 넘긴다. 실행은 아래 req.mission(맥락 포함)으로.
        mission=req.display_mission or req.mission,
        started_at=started_at,
        model=req.model_override,
        effort=req.effort,
        trace_id=trace_id,
        source=req.source if req.source in ("web", "telegram", "cli", "schedule") else "web",
        working_dir=str(working_dir),
    )

    # exec_mode + allow_all → permission_mode 결정
    # 'auto'(완전 자동)는 확인 없이 끝까지 진행 — 권한도 전부 허용
    exec_mode = getattr(req, "exec_mode", "auto_edit")
    perm_mode = "bypassPermissions" if (req.allow_all or exec_mode == "auto") else "acceptEdits"

    # exec_mode → 프롬프트 prefix 적용
    mission_text = req.mission
    if exec_mode == "auto":
        mission_text = (
            "[FULL AUTO MODE] 모든 도구 사용이 사전 승인되어 있습니다. 확인 질문 없이 "
            "스스로 판단하여 작업을 끝까지 완료하세요. 모호한 부분은 합리적 가정을 "
            "명시하고 진행하세요.\n\n" + req.mission
        )
    elif exec_mode == "plan":
        mission_text = (
            "[PLAN MODE] 아래 요청에 대해 상세 실행 계획만 작성하세요. "
            "실제 파일 수정이나 명령 실행은 하지 마세요.\n\n" + req.mission
        )
    elif exec_mode == "ask":
        mission_text = (
            "[ASK MODE] 각 작업 단계를 실행하기 전에 무엇을 할 것인지 먼저 설명하고 진행하세요.\n\n"
            + req.mission
        )

    # v5: 프로젝트 메모리 — 같은 작업 폴더의 최근 성공 미션 요약을 자동 주입.
    # 탭 맥락(context_mission_ids)이 명시된 경우는 그쪽을 우선해 중복 주입을 피한다.
    if not req.context_mission_ids and req.source in ("web", "schedule"):
        try:
            memory = await _storage.get_project_memory(str(working_dir), limit=3)
        except Exception:
            memory = []
        if memory:
            mem_lines: list[str] = ["=== 프로젝트 메모리 (같은 작업 폴더의 최근 성공 미션) ===\n"]
            for i, m in enumerate(memory, 1):
                mem_lines.append(f"[{i}] 요청: {m['mission']}")
                mem_lines.append(f"    결과 요약: {m['summary']}\n")
            mem_lines.append("=== 현재 요청 ===\n")
            mission_text = "\n".join(mem_lines) + mission_text

    # 이전 대화 맥락 주입
    if req.context_mission_ids:
        context_ids = [i for i in req.context_mission_ids[-5:] if isinstance(i, int)]
        try:
            context_entries = await _storage.get_missions_context(context_ids)
        except Exception as e:
            logger.warning("context_fetch_failed", error=str(e))
            context_entries = []
        if context_entries:
            lines: list[str] = ["=== 이 탭의 이전 대화 맥락 ===\n"]
            for i, e in enumerate(context_entries, 1):
                status = "성공" if e["success"] else "실패"
                lines.append(f"[{i}] 요청: {e['mission']}")
                if e["summary"]:
                    lines.append(f"    결과 요약: {e['summary']}")
                lines.append(f"    상태: {status}  비용: ${e['total_cost']:.4f}\n")
            lines.append("=== 현재 요청 ===\n")
            mission_text = "\n".join(lines) + mission_text

    run_options = RunOptions(
        model_override=req.model_override,
        effort=req.effort,
        permission_mode=perm_mode,
    )

    queue = create_queue(mission_id)

    async def _bg() -> None:
        await _run_mission_bg(
            mission_id, mission_text, working_dir, queue, run_options, db_id, trace_id,
            source=req.source if req.source in ("web", "telegram", "cli", "schedule") else "web",
            display_mission=req.display_mission or "",
        )

    await spawn_mission(mission_id, trace_id, _bg, mission_preview=req.mission)
    return MissionStartResponse(mission_id=mission_id, db_id=db_id)


@router.get("", response_model=list[MissionSummarySchema])
async def list_missions(
    limit: Annotated[int, Query(ge=1, le=1000)] = 20,
    offset: Annotated[int, Query(ge=0)] = 0,
    since: Annotated[float | None, Query()] = None,
    until: Annotated[float | None, Query()] = None,
) -> list[MissionSummarySchema]:
    """미션(채팅) 목록. since/until(epoch초) 주면 해당 기간 조회(히스토리 날짜범위)."""
    if not _storage:
        raise HTTPException(status_code=503, detail="스토리지 미초기화")
    if since is not None or until is not None:
        import time as _t
        rows = await _storage.missions_in_range(
            since=since or 0.0, until=until if until is not None else _t.time() + 86400, limit=min(limit, 1000))
    else:
        rows = await _storage.recent_missions(limit=limit, offset=offset)
    return [MissionSummarySchema(**r) for r in rows]


@router.get("/{mission_id}", response_model=MissionDetailSchema)
async def get_mission(mission_id: int) -> MissionDetailSchema:
    if not _storage:
        raise HTTPException(status_code=503, detail="스토리지 미초기화")
    row = await _storage.get_mission(mission_id)
    if not row:
        raise HTTPException(status_code=404, detail="미션을 찾을 수 없습니다")
    return MissionDetailSchema(**row)


@router.get("/{mission_id}/trace", response_model=MissionTraceSchema)
async def get_mission_trace(mission_id: int) -> MissionTraceSchema:
    """Phase 5: trace timeline — 미션의 span 단위 실행 기록 (trace/span/parent)."""
    if not _storage:
        raise HTTPException(status_code=503, detail="스토리지 미초기화")
    row = await _storage.get_mission_trace(mission_id)
    if not row:
        raise HTTPException(status_code=404, detail="미션을 찾을 수 없습니다")
    return MissionTraceSchema(**row)


@router.delete("/{mission_id}/cancel")
async def cancel_mission(mission_id: str) -> dict:
    cancelled = cancel_task(mission_id)
    return {"cancelled": cancelled}


_TAIL_DRAIN_TIMEOUT = 5.0  # mission_done 이후 report_saved 등 후행 이벤트 대기 한도(초)


async def _drain_tail(queue: asyncio.Queue, ws: WebSocket, mission_id: str) -> None:
    """mission_done 이후 큐에 남거나 곧 도착할 후행 이벤트를 한도 시간 안에서 송신."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + _TAIL_DRAIN_TIMEOUT
    while True:
        remaining = deadline - loop.time()
        if remaining <= 0:
            return
        try:
            event = await asyncio.wait_for(queue.get(), timeout=remaining)
        except asyncio.TimeoutError:
            return
        # 단일 큐를 여러 WS가 나눠 소비해도(같은 미션 다중 구독) 모든 소켓에 fan-out.
        await manager.broadcast(mission_id, event)
        # report_saved가 마지막 후행 이벤트 — 받으면 즉시 종료.
        if event.get("type") == "report_saved":
            return


@router.websocket("/{mission_id}/ws")
async def ws_mission(ws: WebSocket, mission_id: str) -> None:
    try:
        await manager.connect(ws, mission_id)

        queue = get_queue(mission_id)
        if queue is None:
            logger.warning("ws_no_queue", mission_id=mission_id)
            try:
                await ws.send_json({"type": "error", "message": "Mission not found or expired"})
            except Exception:
                pass
            return

        async def _send_loop() -> None:
            while True:
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=25.0)
                except asyncio.TimeoutError:
                    try:
                        await ws.send_json({"type": "ping"})
                    except Exception as e:
                        logger.error("ws_send_failed", error=str(e), event_type="ping", mission_id=mission_id)
                        return
                    continue
                # 자기 소켓이 아닌 매니저 broadcast로 — 같은 미션을 여러 WS가 구독해도
                # 큐가 분배되지 않고 모든 소켓이 동일 이벤트를 받는다(이벤트 도난 방지).
                await manager.broadcast(mission_id, event)
                if event.get("type") == "mission_done":
                    # mission_done 뒤에 report_saved가 발행되므로 즉시 닫지 않고
                    # 잠깐 큐를 drain — 안 그러면 report_saved가 영구 유실된다.
                    await _drain_tail(queue, ws, mission_id)
                    return
                if event.get("type") in ("error", "cancelled"):
                    return

        async def _recv_loop() -> None:
            while True:
                await ws.receive_text()

        send_task = asyncio.create_task(_send_loop())
        recv_task = asyncio.create_task(_recv_loop())

        _done, pending = await asyncio.wait(
            {send_task, recv_task},
            return_when=asyncio.FIRST_COMPLETED,
        )
        for task in pending:
            task.cancel()
            try:
                await task
            except (asyncio.CancelledError, Exception):
                pass

    except WebSocketDisconnect:
        pass
    except Exception as e:
        logger.error("ws_handler_error", error=str(e), error_type=type(e).__name__, mission_id=mission_id)
    finally:
        manager.disconnect(ws, mission_id)
