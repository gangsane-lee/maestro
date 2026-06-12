import Chart, { Series, Tooltip } from 'devextreme-react/chart'
import DataGrid, { Column, Paging } from 'devextreme-react/data-grid'
import { useContext, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, MissionSummary, QueueState, Stats } from '../api/client'
import { ActiveMissionsContext } from '../App'
import AgentVillage, { AGENT_META } from '../components/AgentVillage'
import {
  BriefingWidget, InsightPanel, StatusStrip, UsageTiles,
} from '../components/dashboard/Widgets'
import SourceBadge from '../components/SourceBadge'
import { STORAGE_KEYS, getJSON } from '../lib/storage'

// ── 날짜/비용 포매터 ──────────────────────────────────────────────────────────

function formatDate(ts: number) {
  return new Date(ts * 1000).toLocaleString('ko-KR', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  })
}

function formatCost(c: number) {
  return `$${c.toFixed(4)}`
}

// ── Dashboard ─────────────────────────────────────────────────────────────────

export default function Dashboard() {
  const [stats, setStats]     = useState<Stats | null>(null)
  const [missions, setMissions] = useState<MissionSummary[]>([])
  const [queue, setQueue]     = useState<QueueState | null>(null)
  const navigate              = useNavigate()
  const { runningAgents, allAgents } = useContext(ActiveMissionsContext)

  useEffect(() => {
    let cancelled = false
    const refresh = () => {
      api.getStats().then((s) => { if (!cancelled) setStats(s) }).catch(console.error)
      api.listMissions(100).then((m) => { if (!cancelled) setMissions(m) }).catch(console.error)
      api.getQueueState().then((q) => { if (!cancelled) setQueue(q) }).catch(() => {})
    }
    refresh()
    // 10초 간격 + 활성 미션 있으면 더 자주(4초)
    const tick = () => {
      const interval = runningAgents.size > 0 ? 4000 : 10000
      const id = window.setTimeout(() => {
        if (cancelled) return
        refresh()
        tick()
      }, interval)
      return id
    }
    const id = tick()
    return () => { cancelled = true; clearTimeout(id) }
  }, [runningAgents.size])

  const disabledSet = useMemo(
    () => new Set(getJSON<string[]>(STORAGE_KEYS.disabledAgents, [])),
    [],
  )

  // 도메인 매핑 — API의 allAgents 우선, 없으면 AGENT_META 폴백
  const agentDomains = useMemo(() => {
    const map: Record<string, string> = {}
    for (const [name, meta] of Object.entries(AGENT_META)) map[name] = meta.domain
    for (const a of allAgents) map[a.name] = a.domain
    return map
  }, [allAgents])

  return (
    <div>
      <div className="page-title">대시보드</div>

      {/* 시스템 상태 스트립 — 백엔드·봇·스케줄러·디스크/RAM */}
      <StatusStrip />

      {/* 사용량·비용 타일 6종 */}
      <UsageTiles stats={stats} />

      {/* 에이전트 오피스 (2D) — 작업 시 책상으로 출근, 끝나면 라운지에서 배회 */}
      <div className="section-card" style={{ padding: 0, overflow: 'hidden' }}>
        <div style={{ padding: '14px 20px 8px', borderBottom: '1px solid var(--border)' }}>
          <h3 style={{ margin: 0 }}>에이전트 현황</h3>
        </div>
        <AgentVillage runningSet={runningAgents} disabledSet={disabledSet} />
        <div style={{ padding: '6px 16px 10px', display: 'flex', gap: 16, flexWrap: 'wrap' }}>
          {Object.entries(AGENT_META).map(([name, meta]) => (
            <span key={name} style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11 }}>
              <span style={{
                width: 8, height: 8, borderRadius: '50%',
                background: runningAgents.has(name) ? meta.color : disabledSet.has(name) ? '#3a4555' : meta.color,
                opacity: disabledSet.has(name) ? 0.3 : 1,
                boxShadow: runningAgents.has(name) ? `0 0 6px ${meta.color}` : 'none',
              }} />
              <span style={{ color: disabledSet.has(name) ? 'var(--txt-dim)' : 'var(--txt-muted)' }}>
                {meta.label}
              </span>
            </span>
          ))}
        </div>
      </div>

      {/* 미션 대기열 — 동시 실행 한도 초과로 대기 중일 때만 표시 */}
      {queue && queue.waiting.length > 0 && (
        <div className="section-card" style={{ borderColor: 'rgba(251,191,36,0.3)' }}>
          <h3 style={{ color: 'var(--warn)' }}>
            ⏳ 대기열 {queue.waiting.length}건 (동시 실행 한도 {queue.max_concurrent}개 · 실행 중 {queue.running.length}개)
          </h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {queue.waiting.map((w) => (
              <div key={w.mission_id} style={{ fontSize: 12, color: 'var(--txt-muted)' }}>
                · {w.preview || w.mission_id}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 활성 미션 라이브 카드 */}
      {runningAgents.size > 0 && (
        <div className="section-card" style={{ borderColor: 'rgba(251,191,36,0.3)', boxShadow: 'var(--glow-running)' }}>
          <h3 style={{ color: 'var(--mc-running)' }}>● 지금 실행 중인 에이전트 ({runningAgents.size})</h3>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {Array.from(runningAgents).map((name) => {
              const meta = AGENT_META[name]
              return (
                <span key={name} className="agent-chip-running" style={{ animation: 'pulse 1.4s ease-in-out infinite' }}>
                  <span style={{ width: 6, height: 6, borderRadius: '50%', background: meta?.color ?? '#fbbf24', boxShadow: `0 0 6px ${meta?.color ?? '#fbbf24'}` }} />
                  {meta?.label ?? name}
                </span>
              )
            })}
          </div>
        </div>
      )}

      {/* 활동 인사이트 | 오늘의 브리핑·다음 일정 */}
      <div className="dash-row">
        <InsightPanel stats={stats} agentDomains={agentDomains} />
        <BriefingWidget />
      </div>

      {/* 최근 7일 비용 차트 */}
      <div className="section-card">
        <h3>최근 7일 일별 비용 (USD)</h3>
        <Chart dataSource={stats?.daily ?? []} height={200}>
          <Series valueField="total_cost" argumentField="date" type="bar" color="#3182ce" name="비용" />
          <Tooltip enabled />
        </Chart>
      </div>

      {/* 최근 미션 목록 — source 배지 + 바로 재실행 */}
      <div className="section-card">
        <h3>최근 미션</h3>
        <DataGrid
          dataSource={missions.slice(0, 10)}
          showBorders={false}
          rowAlternationEnabled
          onRowClick={(e) => navigate(`/history?id=${e.data.id}`)}
          hoverStateEnabled
        >
          <Column dataField="started_at" caption="시간" width={140}
            calculateCellValue={(r: MissionSummary) => formatDate(r.started_at)} />
          <Column dataField="mission" caption="임무" />
          <Column dataField="source" caption="경로" width={100} alignment="center"
            cellRender={({ data }: { data: MissionSummary }) => <SourceBadge source={data.source} />} />
          <Column dataField="success" caption="결과" width={64} alignment="center"
            cellRender={({ value }: { value: boolean }) => (
              <span>{value ? '✅' : '❌'}</span>
            )} />
          <Column dataField="total_cost" caption="비용" width={90}
            calculateCellValue={(r: MissionSummary) => formatCost(r.total_cost)} />
          <Column caption="" width={92} alignment="center"
            cellRender={({ data }: { data: MissionSummary }) => (
              <button
                className="dash-rerun"
                onClick={(e) => {
                  e.stopPropagation()
                  navigate('/mission', { state: { prefill: data.mission } })
                }}
              >↻ 재실행</button>
            )} />
          <Paging enabled={false} />
        </DataGrid>
      </div>
    </div>
  )
}
