import { useEffect, useState } from 'react'
import { api, MissionTrace, TraceSpan } from '../api/client'

// Phase 5: 미션 trace timeline — span을 parent_task_id 트리 순서로 정렬하고
// started_at + duration_ms 기반 gantt 바를 렌더링한다.
// started_at이 없는 legacy span은 순서 기반(duration 상대 막대)으로 폴백.

interface FlatSpan extends TraceSpan {
  depth: number
}

function flattenByParent(spans: TraceSpan[]): FlatSpan[] {
  const byParent = new Map<string | null, TraceSpan[]>()
  const taskIds = new Set(spans.map((s) => s.task_id))
  for (const s of spans) {
    // 부모가 결과 목록에 없으면 root로 취급 (부모 task 실패·미저장 대비)
    const parent = s.parent_task_id && taskIds.has(s.parent_task_id) ? s.parent_task_id : null
    const list = byParent.get(parent) ?? []
    list.push(s)
    byParent.set(parent, list)
  }
  const out: FlatSpan[] = []
  const visit = (parent: string | null, depth: number) => {
    for (const s of byParent.get(parent) ?? []) {
      out.push({ ...s, depth })
      visit(s.task_id, depth + 1)
    }
  }
  visit(null, 0)
  // 순환 등으로 누락된 span은 끝에 root로 붙임
  if (out.length < spans.length) {
    const seen = new Set(out.map((s) => s.task_id))
    for (const s of spans) if (!seen.has(s.task_id)) out.push({ ...s, depth: 0 })
  }
  return out
}

function formatSec(ms: number) {
  return ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s` : `${(ms / 1000).toFixed(1)}s`
}

const BAR_OK = 'rgba(52,211,153,0.55)'
const BAR_FAIL = 'rgba(248,113,113,0.55)'

export default function TraceTimeline({ missionId }: { missionId: number }) {
  const [trace, setTrace] = useState<MissionTrace | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setTrace(null)
    setError(null)
    api.getMissionTrace(missionId)
      .then(setTrace)
      .catch((e) => setError(String(e)))
  }, [missionId])

  if (error) {
    return <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>타임라인 로드 실패: {error}</div>
  }
  if (!trace) {
    return <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>타임라인 로딩 중...</div>
  }
  if (trace.spans.length === 0) {
    return <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>기록된 span이 없습니다</div>
  }

  const flat = flattenByParent(trace.spans)
  const hasTiming = flat.some((s) => s.started_at !== null)

  // gantt 기준 구간 계산
  const starts = flat.filter((s) => s.started_at !== null).map((s) => s.started_at as number)
  const t0 = hasTiming ? Math.min(...starts, trace.started_at) : trace.started_at
  const tEnd = hasTiming
    ? Math.max(...flat.map((s) => (s.started_at ?? t0) + s.duration_ms / 1000), trace.ended_at ?? 0)
    : t0 + 1
  const total = Math.max(tEnd - t0, 0.001)
  const maxDuration = Math.max(...flat.map((s) => s.duration_ms), 1)

  return (
    <div>
      <div style={{ fontSize: 11, color: 'var(--txt-muted)', marginBottom: 8 }}>
        trace: <span style={{ fontFamily: '"Cascadia Code", monospace' }}>{trace.trace_id ?? '(없음)'}</span>
        {!hasTiming && <span style={{ marginLeft: 8, color: 'var(--txt-muted)' }}>· 시작 시각 미기록 — 상대 길이만 표시</span>}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {flat.map((s) => {
          const leftPct = hasTiming && s.started_at !== null
            ? ((s.started_at - t0) / total) * 100
            : 0
          const widthPct = hasTiming && s.started_at !== null
            ? Math.max((s.duration_ms / 1000 / total) * 100, 0.8)
            : Math.max((s.duration_ms / maxDuration) * 100, 0.8)
          return (
            <div key={s.span_id ?? s.task_id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div
                style={{
                  width: 220,
                  flexShrink: 0,
                  paddingLeft: s.depth * 14,
                  fontSize: 11,
                  color: 'var(--txt-muted)',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
                title={`${s.task_id}${s.parent_task_id ? ` ← ${s.parent_task_id}` : ''}`}
              >
                {s.depth > 0 && <span style={{ color: 'var(--txt-dim)' }}>└ </span>}
                <span style={{ color: s.success ? 'var(--txt)' : 'var(--error)', fontWeight: 600 }}>{s.agent}</span>
                <span style={{ color: 'var(--txt-muted)' }}> · {s.task_id}</span>
              </div>
              <div style={{ flex: 1, position: 'relative', height: 16, background: 'var(--bg-card)', borderRadius: 3 }}>
                <div
                  style={{
                    position: 'absolute',
                    left: `${leftPct}%`,
                    width: `${widthPct}%`,
                    top: 2,
                    bottom: 2,
                    borderRadius: 3,
                    background: s.success ? BAR_OK : BAR_FAIL,
                    border: hasTiming && s.started_at === null ? '1px dashed rgba(148,163,184,0.5)' : 'none',
                  }}
                  title={`${s.agent} · ${formatSec(s.duration_ms)} · $${s.cost.toFixed(4)}`}
                />
              </div>
              <div style={{ width: 64, flexShrink: 0, fontSize: 11, color: 'var(--txt-muted)', textAlign: 'right' }}>
                {formatSec(s.duration_ms)}
              </div>
            </div>
          )
        })}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6, fontSize: 10, color: 'var(--txt-dim)' }}>
        <span>0s</span>
        {hasTiming && <span>{formatSec(total * 1000)}</span>}
      </div>
    </div>
  )
}
