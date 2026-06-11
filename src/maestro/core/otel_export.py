"""OpenTelemetry trace export (Phase 6) — 의존성 없는 OTLP/HTTP JSON 구현.

OTEL_EXPORTER_OTLP_ENDPOINT 환경변수가 설정된 경우에만 동작한다
(예: http://localhost:4318 — Jaeger/Tempo/Collector의 OTLP HTTP 수신부).
미션 완료 시 mission(root span) + task(child span)들을 {endpoint}/v1/traces로 POST.

내부 ID 형식 변환:
- trace_id 'tr_<16hex>' → OTel traceId 32hex (zero-pad)
- span_id  'sp_<12hex>' → OTel spanId 16hex (zero-pad)
실패는 모두 swallow — 관측 경로가 미션 파이프라인을 깨지 않는다.
"""

from __future__ import annotations

import os
import time
from typing import Any

import aiohttp
import structlog

logger = structlog.get_logger()

_SERVICE_NAME = "maestro"


def _endpoint() -> str | None:
    raw = os.getenv("OTEL_EXPORTER_OTLP_ENDPOINT", "").strip().rstrip("/")
    return raw or None


def _hex_trace_id(trace_id: str | None) -> str | None:
    if not trace_id or not trace_id.startswith("tr_"):
        return None
    h = trace_id[3:]
    return h.rjust(32, "0") if all(c in "0123456789abcdef" for c in h) else None


def _hex_span_id(span_id: str | None) -> str | None:
    if not span_id or not span_id.startswith("sp_"):
        return None
    h = span_id[3:]
    return h.rjust(16, "0") if all(c in "0123456789abcdef" for c in h) else None


def _attr(key: str, value: Any) -> dict:
    if isinstance(value, bool):
        return {"key": key, "value": {"boolValue": value}}
    if isinstance(value, (int,)):
        return {"key": key, "value": {"intValue": str(value)}}
    if isinstance(value, float):
        return {"key": key, "value": {"doubleValue": value}}
    return {"key": key, "value": {"stringValue": str(value)[:300]}}


def _ns(epoch_sec: float) -> str:
    return str(int(epoch_sec * 1_000_000_000))


def build_otlp_payload(
    mission: str,
    trace_id: str,
    started_at: float,
    ended_at: float,
    success: bool,
    results: list[dict],
) -> dict | None:
    """미션 1건 → OTLP/JSON ExportTraceServiceRequest. trace_id 형식이 어긋나면 None."""
    t_hex = _hex_trace_id(trace_id)
    if not t_hex:
        return None

    # root span id: trace의 16hex를 그대로 span id로 사용 (미션당 1 root, 충돌 없음)
    root_span_hex = trace_id[3:].rjust(16, "0")

    spans: list[dict] = [{
        "traceId": t_hex,
        "spanId": root_span_hex,
        "name": f"mission: {mission[:80]}",
        "kind": 1,  # SPAN_KIND_INTERNAL
        "startTimeUnixNano": _ns(started_at),
        "endTimeUnixNano": _ns(ended_at),
        "attributes": [
            _attr("maestro.mission", mission[:300]),
            _attr("maestro.success", success),
        ],
        "status": {"code": 1 if success else 2},  # OK / ERROR
    }]

    for r in results:
        s_hex = _hex_span_id(r.get("span_id"))
        if not s_hex:
            continue
        start = r.get("started_at") or started_at
        duration = (r.get("duration_ms") or 0) / 1000
        parent = r.get("parent_task_id")
        spans.append({
            "traceId": t_hex,
            "spanId": s_hex,
            "parentSpanId": root_span_hex,
            "name": f"{r.get('agent', 'agent')}: {r.get('task_id', '')}"[:120],
            "kind": 1,
            "startTimeUnixNano": _ns(start),
            "endTimeUnixNano": _ns(start + duration),
            "attributes": [
                _attr("maestro.agent", r.get("agent", "")),
                _attr("maestro.task_id", r.get("task_id", "")),
                _attr("maestro.cost_usd", float(r.get("cost") or 0.0)),
                *([_attr("maestro.parent_task_id", parent)] if parent else []),
            ],
            "status": {"code": 1 if r.get("success") else 2},
        })

    return {
        "resourceSpans": [{
            "resource": {"attributes": [_attr("service.name", _SERVICE_NAME)]},
            "scopeSpans": [{
                "scope": {"name": "maestro.commander"},
                "spans": spans,
            }],
        }]
    }


async def maybe_export_trace(
    mission: str,
    trace_id: str | None,
    started_at: float,
    ended_at: float,
    success: bool,
    results: list[dict],
) -> None:
    """엔드포인트가 설정돼 있으면 trace 송신. 어떤 실패도 전파하지 않는다."""
    endpoint = _endpoint()
    if not endpoint or not trace_id:
        return
    payload = build_otlp_payload(
        mission, trace_id, started_at, ended_at or time.time(), success, results
    )
    if payload is None:
        return
    try:
        timeout = aiohttp.ClientTimeout(total=5)
        async with aiohttp.ClientSession(timeout=timeout) as session:
            async with session.post(f"{endpoint}/v1/traces", json=payload) as resp:
                if resp.status >= 300:
                    logger.warning("otel_export_http_error", status=resp.status)
                else:
                    logger.debug("otel_export_ok", spans=sum(
                        len(ss["spans"]) for rs in payload["resourceSpans"] for ss in rs["scopeSpans"]
                    ))
    except Exception as exc:
        logger.warning("otel_export_failed", error=str(exc)[:150])


__all__ = ["maybe_export_trace", "build_otlp_payload"]
