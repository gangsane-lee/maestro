import DataGrid, { Column, FilterRow, Pager, Paging, SearchPanel } from 'devextreme-react/data-grid'
import Popup from 'devextreme-react/popup'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, MissionDetail, MissionSummary } from '../api/client'
import TraceTimeline from '../components/TraceTimeline'

function formatDate(ts: number) {
  return new Date(ts * 1000).toLocaleString('ko-KR')
}

function formatDuration(started: number, ended: number | null) {
  if (!ended) return '—'
  const s = Math.round(ended - started)
  return s > 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`
}

// 미션 입력 경로 표시 (v4: missions.source)
const SOURCE_LABEL: Record<string, { icon: string; text: string; color: string }> = {
  web:      { icon: '🖥', text: 'MAESTRO',  color: '#60a5fa' },
  telegram: { icon: '✈️', text: '텔레그램', color: '#38bdf8' },
  schedule: { icon: '⏰', text: '예약',     color: '#fbbf24' },
  cli:      { icon: '⌨', text: 'CLI',      color: '#94a3b8' },
}

function SourceBadge({ source }: { source?: string }) {
  const s = SOURCE_LABEL[source ?? 'web'] ?? SOURCE_LABEL.web
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: s.color }}>
      <span>{s.icon}</span>{s.text}
    </span>
  )
}

export default function History() {
  const [missions, setMissions] = useState<MissionSummary[]>([])
  const [selected, setSelected] = useState<MissionDetail | null>(null)
  const [popupVisible, setPopupVisible] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const navigate = useNavigate()

  useEffect(() => {
    api.listMissions(100)
      .then(setMissions)
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false))
  }, [])

  const handleRowClick = async (id: number) => {
    try {
      const detail = await api.getMission(id)
      setSelected(detail)
      setPopupVisible(true)
    } catch (e) {
      console.error('getMission failed:', e)
    }
  }

  return (
    <div>
      <div className="page-title">미션 히스토리</div>

      {error && (
        <div style={{ color: '#f87171', fontSize: 13, marginBottom: 16, padding: '10px 14px', background: 'rgba(239,68,68,0.08)', borderRadius: 8, border: '1px solid rgba(239,68,68,0.2)' }}>
          데이터 로드 실패: {error}
        </div>
      )}

      <div className="section-card">
        <DataGrid
          dataSource={missions}
          keyExpr="id"
          showBorders={false}
          rowAlternationEnabled
          hoverStateEnabled
          noDataText={loading ? '로딩 중...' : '미션 기록 없음'}
          onRowClick={(e) => handleRowClick(e.data.id)}
        >
          <SearchPanel visible placeholder="검색..." />
          <FilterRow visible />
          <Column
            dataField="started_at"
            caption="시작 시각"
            width={170}
            defaultSortOrder="desc"
            cellRender={({ value }: { value: number }) => <span>{formatDate(value)}</span>}
          />
          <Column dataField="mission" caption="임무" />
          <Column
            dataField="source"
            caption="입력 경로"
            width={110}
            alignment="center"
            cellRender={({ value }: { value?: string }) => <SourceBadge source={value} />}
          />
          <Column
            dataField="success"
            caption="결과"
            width={70}
            alignment="center"
            cellRender={({ value }: { value: boolean }) => <span>{value ? '✅' : '❌'}</span>}
          />
          <Column
            dataField="total_cost"
            caption="비용 (USD)"
            width={110}
            alignment="right"
            cellRender={({ value }: { value: number }) => <span>${value.toFixed(4)}</span>}
          />
          <Paging defaultPageSize={20} />
          <Pager showPageSizeSelector showInfo />
        </DataGrid>
      </div>

      <Popup
        visible={popupVisible}
        onHiding={() => setPopupVisible(false)}
        title={selected ? `미션 #${selected.id} — ${selected.mission.slice(0, 40)}` : ''}
        width="90%"
        height="90%"
        maxWidth={1280}
        dragEnabled
        showCloseButton
        contentRender={() => {
          if (!selected) return <div />
          return (
            // DevExtreme ScrollView는 Popup 내부에서 높이 계산이 어긋나
            // 하단 내용이 잘리는 문제가 있어 일반 스크롤 컨테이너 사용
            <div style={{ height: '100%', overflowY: 'auto', overflowX: 'hidden' }}>
              <div style={{ padding: '4px 12px 32px 8px' }}>
                {/* Mission text */}
                <div style={{ fontSize: 13, color: 'var(--txt-muted)', marginBottom: 14, lineHeight: 1.6, padding: '10px 12px', background: 'var(--bg-card)', borderRadius: 6, border: '1px solid var(--border)' }}>
                  {selected.mission}
                </div>

                {/* Meta row */}
                <div style={{ display: 'flex', gap: 20, marginBottom: 16, fontSize: 12, color: 'var(--txt-muted)', flexWrap: 'wrap' }}>
                  <span>시작: {formatDate(selected.started_at)}</span>
                  <span>소요: {formatDuration(selected.started_at, selected.ended_at)}</span>
                  <span>비용: ${selected.total_cost.toFixed(4)}</span>
                  <SourceBadge source={selected.source} />
                  <button
                    onClick={() => {
                      setPopupVisible(false)
                      navigate('/mission', { state: { prefill: selected.mission } })
                    }}
                    style={{
                      marginLeft: 'auto', padding: '4px 12px', fontSize: 12, cursor: 'pointer',
                      background: 'rgba(59,130,246,0.12)', color: '#60a5fa',
                      border: '1px solid rgba(59,130,246,0.3)', borderRadius: 6, fontWeight: 600,
                    }}
                    title="이 미션 내용을 명령 입력창에 채워 다시 실행합니다"
                  >
                    🔁 다시 실행
                  </button>
                  <span style={{ color: selected.success ? 'var(--success)' : 'var(--error)', fontWeight: 600 }}>
                    {selected.success ? '✅ 성공' : '❌ 실패'}
                  </span>
                </div>

                {/* Summary */}
                {selected.summary && (
                  <div style={{ marginBottom: 18 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--txt-muted)', textTransform: 'uppercase', letterSpacing: '1px', marginBottom: 8 }}>요약</div>
                    <div className="summary-box">{selected.summary}</div>
                  </div>
                )}

                {/* Trace timeline (Phase 5) */}
                {selected.results.length > 0 && (
                  <div style={{ marginBottom: 18 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--txt-muted)', textTransform: 'uppercase', letterSpacing: '1px', marginBottom: 8 }}>
                      실행 타임라인
                    </div>
                    <TraceTimeline missionId={selected.id} />
                  </div>
                )}

                {/* Agent results */}
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--txt-muted)', textTransform: 'uppercase', letterSpacing: '1px', marginBottom: 10 }}>
                  에이전트 결과 ({selected.results.length}개)
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {selected.results.map((r) => (
                    <div key={r.task_id} className={`event-card ${r.success ? 'success' : 'fail'}`}>
                      <div className="event-agent">
                        {r.success ? '✅' : '❌'} {r.agent}
                        <span style={{ color: 'var(--txt-dim)', fontWeight: 400, marginLeft: 6 }}>· {r.task_id}</span>
                      </div>
                      <div className="event-meta">
                        ${r.cost.toFixed(4)} · {(r.duration_ms / 1000).toFixed(1)}s
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--txt-muted)', whiteSpace: 'pre-wrap', fontFamily: '"Cascadia Code", monospace', lineHeight: 1.5 }}>
                        {r.content.slice(0, 500)}{r.content.length > 500 ? '…' : ''}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )
        }}
      />
    </div>
  )
}
