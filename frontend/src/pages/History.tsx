import DataGrid, { Column, FilterRow, Pager, Paging, SearchPanel } from 'devextreme-react/data-grid'
import Popup from 'devextreme-react/popup'
import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, MissionDetail, MissionSummary } from '../api/client'
import SourceBadge from '../components/SourceBadge'
import TraceTimeline from '../components/TraceTimeline'

function formatDate(ts: number) {
  return new Date(ts * 1000).toLocaleString('ko-KR')
}

function formatDuration(started: number, ended: number | null) {
  if (!ended) return '—'
  const s = Math.round(ended - started)
  return s > 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`
}

// SourceBadge는 components/SourceBadge.tsx 공용 컴포넌트 사용

export default function History() {
  const [missions, setMissions] = useState<MissionSummary[]>([])
  const [selected, setSelected] = useState<MissionDetail | null>(null)
  const [popupVisible, setPopupVisible] = useState(false)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [lastSync, setLastSync] = useState<Date | null>(null)
  const [error, setError] = useState<string | null>(null)
  // 긴 에이전트 결과 펼침 상태 (팝업 내, task_id 기준)
  const [expandedResults, setExpandedResults] = useState<Set<string>>(new Set())
  const navigate = useNavigate()

  const refresh = useCallback((manual = false) => {
    if (manual) setRefreshing(true)
    api.listMissions(100)
      .then((m) => { setMissions(m); setLastSync(new Date()); setError(null) })
      .catch((e) => setError(String(e)))
      .finally(() => { setLoading(false); setRefreshing(false) })
  }, [])

  // 최초 로드 + 1분 자동 갱신 — 텔레그램·예약 미션도 가만히 둬도 나타난다
  useEffect(() => {
    refresh()
    const id = setInterval(refresh, 60_000)
    return () => clearInterval(id)
  }, [refresh])

  const handleRowClick = async (id: number) => {
    try {
      const detail = await api.getMission(id)
      setSelected(detail)
      setExpandedResults(new Set())
      setPopupVisible(true)
    } catch (e) {
      console.error('getMission failed:', e)
    }
  }

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div className="page-title" style={{ marginBottom: 18 }}>미션 히스토리</div>
        <button
          onClick={() => refresh(true)}
          disabled={refreshing}
          title="지금 새로고침 (1분마다 자동 갱신)"
          style={{
            marginBottom: 18, padding: '5px 13px', fontSize: 12, fontWeight: 600,
            cursor: refreshing ? 'wait' : 'pointer', borderRadius: 8,
            background: 'var(--bg-card)', color: 'var(--txt-muted)',
            border: '1px solid var(--border)',
          }}
        >
          {refreshing ? '갱신 중…' : '↻ 새로고침'}
        </button>
        {lastSync && (
          <span style={{ marginBottom: 18, fontSize: 11, color: 'var(--txt-muted)' }}>
            마지막 동기화 {lastSync.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
          </span>
        )}
      </div>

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
                  {selected.results.map((r) => {
                    // 결과 전문 표시 — 길면 접고, 버튼으로 전체 펼침 (잘림 '…' 문제 해소)
                    const COLLAPSE_AT = 2000
                    const isLong = r.content.length > COLLAPSE_AT
                    const expanded = expandedResults.has(r.task_id)
                    const shown = !isLong || expanded ? r.content : r.content.slice(0, COLLAPSE_AT)
                    return (
                      <div key={r.task_id} className={`event-card ${r.success ? 'success' : 'fail'}`}>
                        <div className="event-agent">
                          {r.success ? '✅' : '❌'} {r.agent}
                          <span style={{ color: 'var(--txt-muted)', fontWeight: 400, marginLeft: 6 }}>· {r.task_id}</span>
                        </div>
                        <div className="event-meta">
                          ${r.cost.toFixed(4)} · {(r.duration_ms / 1000).toFixed(1)}s
                          {isLong && <span style={{ marginLeft: 8 }}>· {r.content.length.toLocaleString()}자</span>}
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--txt-muted)', whiteSpace: 'pre-wrap', fontFamily: '"Cascadia Code", monospace', lineHeight: 1.5, wordBreak: 'break-word' }}>
                          {shown}{isLong && !expanded ? '…' : ''}
                        </div>
                        {isLong && (
                          <button
                            onClick={() => setExpandedResults((prev) => {
                              const next = new Set(prev)
                              if (next.has(r.task_id)) next.delete(r.task_id)
                              else next.add(r.task_id)
                              return next
                            })}
                            style={{
                              marginTop: 8, padding: '4px 12px', fontSize: 11, fontWeight: 600,
                              cursor: 'pointer', borderRadius: 6,
                              background: 'color-mix(in srgb, var(--accent) 12%, transparent)',
                              color: 'var(--accent)',
                              border: '1px solid color-mix(in srgb, var(--accent) 30%, transparent)',
                            }}
                          >
                            {expanded ? '▲ 접기' : `▼ 전체 보기 (${r.content.length.toLocaleString()}자)`}
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>
          )
        }}
      />
    </div>
  )
}
