import DataGrid, { Column, FilterPanel, FilterRow, HeaderFilter, Pager, Paging, SearchPanel } from 'devextreme-react/data-grid'
import Popup from 'devextreme-react/popup'
import { useCallback, useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { api, MissionDetail, MissionSummary } from '../api/client'
import SourceBadge from '../components/SourceBadge'
import TraceTimeline from '../components/TraceTimeline'
import ErrorBanner from '../components/ErrorBanner'
import AlertLog from '../components/AlertLog'
import { useEsc } from '../lib/useEsc'
import { usePolling } from '../lib/usePolling'

type HistTab = 'missions' | 'alerts'

function formatDate(ts: number) {
  return new Date(ts * 1000).toLocaleString('ko-KR')
}

// 로컬 날짜 ↔ YYYY-MM-DD (date input). 기본 조회: 최근 1개월.
const toYmd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const monthAgoYmd = () => { const d = new Date(); d.setMonth(d.getMonth() - 1); return toYmd(d) }
const dateInput: React.CSSProperties = { padding: '5px 9px', fontSize: 12, background: 'var(--bg-surface)', color: 'var(--txt)', border: '1px solid var(--border)', borderRadius: 7, colorScheme: 'dark' }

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
  useEsc(popupVisible, () => setPopupVisible(false))
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [lastSync, setLastSync] = useState<Date | null>(null)
  const [error, setError] = useState<string | null>(null)
  // 긴 에이전트 결과 펼침 상태 (팝업 내, task_id 기준)
  const [expandedResults, setExpandedResults] = useState<Set<string>>(new Set())
  const location = useLocation()
  const initialTab = (location.state as { tab?: HistTab } | null)?.tab
  const [tab, setTab] = useState<HistTab>(initialTab ?? 'missions')
  // 종 패널의 '알림 상세보기'로 들어오면 알림함 탭으로 전환 (이미 마운트된 경우 대비)
  useEffect(() => {
    const t = (location.state as { tab?: HistTab } | null)?.tab
    if (t) setTab(t)
  }, [location.state])
  const navigate = useNavigate()

  // 날짜 범위 — 기본 최근 1개월. SEARCH 누르면 그 범위로 재조회.
  const [fromDate, setFromDate] = useState(monthAgoYmd())
  const [toDate, setToDate] = useState(toYmd(new Date()))

  const refresh = useCallback((manual = false) => {
    if (manual) setRefreshing(true)
    const since = new Date(`${fromDate}T00:00:00`).getTime() / 1000
    const until = new Date(`${toDate}T23:59:59`).getTime() / 1000
    api.listMissions(1000, 0, { since, until })
      .then((m) => {
        // 내용 동일 시 참조 유지 — 매분 DataGrid 재바인딩(필터·정렬 재평가) 방지
        setMissions((prev) => (JSON.stringify(prev) === JSON.stringify(m) ? prev : m))
        setLastSync(new Date()); setError(null)
      })
      .catch((e) => setError(String(e)))
      .finally(() => { setLoading(false); setRefreshing(false) })
  }, [fromDate, toDate])

  // 최초 로드 + 1분 자동 갱신 — 텔레그램·예약 채팅도 가만히 둬도 나타난다
  usePolling(refresh, 60_000)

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
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div className="page-title" style={{ marginBottom: 18 }}>히스토리</div>
        {tab === 'missions' && lastSync && (
          <span style={{ marginBottom: 18, fontSize: 11, color: 'var(--txt-muted)' }}>
            마지막 동기화 {lastSync.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
          </span>
        )}
        {tab === 'missions' && (
          <div style={{ marginLeft: 'auto', marginBottom: 18, display: 'flex', alignItems: 'center', gap: 6 }}>
            <input type="date" value={fromDate} max={toDate} onChange={(e) => setFromDate(e.target.value)} style={dateInput} title="조회 시작일" />
            <span style={{ color: 'var(--txt-dim)', fontSize: 12 }}>~</span>
            <input type="date" value={toDate} min={fromDate} onChange={(e) => setToDate(e.target.value)} style={dateInput} title="조회 종료일" />
            <button onClick={() => refresh(true)} disabled={refreshing}
              style={{ padding: '6px 16px', fontSize: 12, fontWeight: 800, letterSpacing: '0.5px', cursor: refreshing ? 'wait' : 'pointer', borderRadius: 8, border: '1px solid transparent', background: 'linear-gradient(135deg, var(--accent), var(--accent-p))', color: '#fff' }}>
              {refreshing ? '조회 중…' : 'SEARCH'}
            </button>
          </div>
        )}
      </div>

      {/* 탭 — 채팅(미션) / 알림함 */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
        {([['missions', '💬 채팅'], ['alerts', '🔔 알림함']] as const).map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)} style={{
            padding: '7px 16px', fontSize: 13, fontWeight: 700, cursor: 'pointer', borderRadius: 10,
            border: `1px solid ${tab === k ? 'transparent' : 'var(--border)'}`,
            background: tab === k ? 'linear-gradient(135deg, var(--accent), var(--accent-p))' : 'var(--bg-card)',
            color: tab === k ? '#fff' : 'var(--txt-muted)',
          }}>{label}</button>
        ))}
      </div>

      {tab === 'alerts' && <AlertLog />}

      {tab === 'missions' && <>
      <ErrorBanner message={error ? `데이터 로드 실패: ${error}` : null} />

      <div className="section-card">
        <DataGrid
          dataSource={missions}
          keyExpr="id"
          showBorders={false}
          rowAlternationEnabled
          hoverStateEnabled
          noDataText={loading ? '로딩 중...' : '해당 기간 채팅 기록 없음'}
          onRowClick={(e) => handleRowClick(e.data.id)}
        >
          <SearchPanel visible placeholder="검색..." />
          <FilterRow visible />
          <HeaderFilter visible />
          <FilterPanel visible />
          <Column
            dataField="started_at"
            caption="시간"
            width={170}
            alignment="center"
            allowHeaderFiltering={false}
            defaultSortOrder="desc"
            cellRender={({ value }: { value: number }) => <span style={{ display: 'block', textAlign: 'center' }}>{formatDate(value)}</span>}
          />
          <Column dataField="mission" caption="임무" allowHeaderFiltering={false} />
          <Column
            dataField="source"
            caption="입력 경로"
            width={120}
            alignment="center"
            allowHeaderFiltering
            allowFiltering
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
      {/* 시스템 창 하단 여유 공간 */}
      <div style={{ height: 56 }} />
      </>}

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
                    title="이 미션 내용을 채팅에 채워 다시 실행합니다"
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
