import { useCallback, useEffect, useState } from 'react'
import { api, type NewsWatch } from '../api/client'

// 뉴스 브리핑 — 키워드별로 매일 지정 시각에 Google News TOP 10 수집·텔레그램 발송.
// 키워드/시간은 인라인 편집, 카드 펼치면 최근 수집 결과(제목+링크) 표시.

function formatTs(ts: number | null): string {
  if (!ts) return '—'
  return new Date(ts * 1000).toLocaleString('ko-KR', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  })
}

const inputStyle: React.CSSProperties = {
  background: 'var(--bg-surface)', color: 'var(--txt)',
  border: '1px solid var(--border)', borderRadius: 8,
  padding: '8px 12px', fontSize: 13,
}

const DOW = ['월', '화', '수', '목', '금', '토', '일']

function scheduleText(w: { time: string; days: number[] }): string {
  if (!w.days || w.days.length === 0 || w.days.length === 7) return `매일 ${w.time}`
  if (w.days.join() === '0,1,2,3,4') return `평일 ${w.time}`
  if (w.days.join() === '5,6') return `주말 ${w.time}`
  return `${[...w.days].sort().map((d) => DOW[d]).join('·')} ${w.time}`
}

// 요일 선택 칩 — '매일' + 월~일 토글. value 빈 배열 = 매일.
function DayPicker({ value, onChange, compact }: {
  value: number[]
  onChange: (days: number[]) => void
  compact?: boolean
}) {
  const isDaily = value.length === 0
  const chip = (active: boolean): React.CSSProperties => ({
    padding: compact ? '4px 9px' : '6px 12px',
    fontSize: compact ? 11 : 12,
    fontWeight: 600,
    cursor: 'pointer',
    borderRadius: 999,
    border: `1px solid ${active ? 'color-mix(in srgb, var(--accent) 55%, transparent)' : 'var(--border)'}`,
    background: active ? 'color-mix(in srgb, var(--accent) 18%, transparent)' : 'var(--bg-card)',
    color: active ? 'var(--accent)' : 'var(--txt-muted)',
    transition: 'all 0.15s ease',
    lineHeight: 1.2,
  })
  const toggle = (d: number) => {
    const next = value.includes(d) ? value.filter((x) => x !== d) : [...value, d].sort()
    onChange(next.length === 7 ? [] : next)
  }
  return (
    <div style={{ display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' }}>
      <button style={chip(isDaily)} onClick={() => onChange([])} title="매일 실행">매일</button>
      <span style={{ width: 1, height: 16, background: 'var(--border)' }} />
      {DOW.map((d, i) => (
        <button
          key={d}
          style={chip(!isDaily && value.includes(i))}
          onClick={() => toggle(i)}
          title={`${d}요일 ${value.includes(i) ? '제외' : '포함'}`}
        >
          {d}
        </button>
      ))}
    </div>
  )
}

export default function News() {
  const [watches, setWatches] = useState<NewsWatch[]>([])
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<number | null>(null)
  const [fetching, setFetching] = useState<number | null>(null)
  const [editing, setEditing] = useState<number | null>(null)
  const [editKeyword, setEditKeyword] = useState('')
  const [editTime, setEditTime] = useState('08:00')
  const [editDays, setEditDays] = useState<number[]>([])
  const [editLimit, setEditLimit] = useState(10)

  // 신규 등록 폼
  const [keyword, setKeyword] = useState('')
  const [time, setTime] = useState('08:00')
  const [days, setDays] = useState<number[]>([])
  const [limitCount, setLimitCount] = useState(10)
  const [notify, setNotify] = useState(true)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(() => {
    api.listNewsWatches().then(setWatches).catch((e) => setError(String(e)))
  }, [])

  useEffect(() => {
    refresh()
    const id = setInterval(refresh, 60_000)
    return () => clearInterval(id)
  }, [refresh])

  const handleCreate = async () => {
    if (!keyword.trim()) return
    setBusy(true)
    try {
      const w = await api.createNewsWatch({ keyword: keyword.trim(), time, days, limit_count: limitCount, notify_telegram: notify })
      setKeyword('')
      refresh()
      // 등록 직후 바로 한 번 수집해서 결과를 보여줌
      setFetching(w.id)
      await api.fetchNewsNow(w.id).catch(() => {})
      setFetching(null)
      setExpanded(w.id)
      refresh()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  const handleFetchNow = async (w: NewsWatch) => {
    setFetching(w.id)
    try {
      await api.fetchNewsNow(w.id)
      setExpanded(w.id)
      refresh()
    } catch (e) {
      setError(String(e))
    } finally {
      setFetching(null)
    }
  }

  const startEdit = (w: NewsWatch) => {
    setEditing(w.id)
    setEditKeyword(w.keyword)
    setEditTime(w.time)
    setEditDays(w.days ?? [])
    setEditLimit(w.limit_count ?? 10)
  }

  const saveEdit = async (w: NewsWatch) => {
    try {
      await api.updateNewsWatch(w.id, { keyword: editKeyword.trim(), time: editTime, days: editDays, limit_count: editLimit })
      setEditing(null)
      refresh()
    } catch (e) {
      setError(String(e))
    }
  }

  const remove = (w: NewsWatch) => {
    if (!window.confirm(`"${w.keyword}" 브리핑을 삭제할까요?`)) return
    api.deleteNewsWatch(w.id).then(refresh).catch((e) => setError(String(e)))
  }

  const toggle = (w: NewsWatch) =>
    api.updateNewsWatch(w.id, { enabled: !w.enabled }).then(refresh).catch((e) => setError(String(e)))

  const toggleNotify = (w: NewsWatch) =>
    api.updateNewsWatch(w.id, { notify_telegram: !w.notify_telegram }).then(refresh).catch((e) => setError(String(e)))

  return (
    <div>
      <div className="page-title">뉴스 브리핑</div>

      {error && (
        <div style={{ color: 'var(--error)', fontSize: 13, marginBottom: 16, padding: '10px 14px', background: 'rgba(239,68,68,0.08)', borderRadius: 8, border: '1px solid rgba(239,68,68,0.2)' }}>
          {error}
          <button onClick={() => setError(null)} style={{ marginLeft: 10, background: 'none', border: 'none', color: 'var(--error)', cursor: 'pointer' }}>✕</button>
        </div>
      )}

      <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginBottom: 16, lineHeight: 1.6 }}>
        키워드를 등록하면 매일 지정한 시각에 Google 뉴스 주요 기사 TOP 10(제목+링크)을 수집하고,
        텔레그램 알림이 켜진 키워드는 봇으로도 전송됩니다. 주식 공부·시황 파악용으로 활용하세요.
      </div>

      {/* 등록 카드 — 키워드 줄 + 일정 줄 */}
      <div className="section-card">
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 12 }}>
          <input
            style={{ ...inputStyle, flex: 1, minWidth: 200, fontSize: 14, padding: '10px 14px' }}
            placeholder="키워드 (예: 삼성전자, 미국 금리, 반도체)"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleCreate() }}
          />
          <button
            onClick={handleCreate}
            disabled={busy || !keyword.trim()}
            style={{
              padding: '10px 22px', fontSize: 13, fontWeight: 700, cursor: 'pointer',
              background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 10,
              opacity: !keyword.trim() || busy ? 0.5 : 1, whiteSpace: 'nowrap',
              boxShadow: keyword.trim() ? '0 2px 10px color-mix(in srgb, var(--accent) 35%, transparent)' : 'none',
            }}
          >
            {busy ? '등록 중…' : '＋ 브리핑 추가'}
          </button>
        </div>
        <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
          <DayPicker value={days} onChange={setDays} />
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--txt-muted)' }}>
            🕗 <input style={{ ...inputStyle, width: 150, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }} type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--txt-muted)' }}>
            TOP
            <select style={{ ...inputStyle, width: 64, fontWeight: 600 }} value={limitCount} onChange={(e) => setLimitCount(Number(e.target.value))}>
              {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            건
          </span>
          <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--txt-muted)', cursor: 'pointer' }}>
            <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> ✈️ 텔레그램 발송
          </label>
          <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--accent)', fontWeight: 600 }}>
            {scheduleText({ time, days })} · TOP {limitCount} 수집
          </span>
        </div>
      </div>

      {/* 키워드 카드 목록 */}
      {watches.length === 0 ? (
        <div className="section-card" style={{ color: 'var(--txt-muted)', fontSize: 13 }}>
          등록된 키워드가 없습니다. 위에서 첫 키워드를 추가해 보세요.
        </div>
      ) : (
        watches.map((w) => (
          <div key={w.id} className="section-card" style={{ opacity: w.enabled ? 1 : 0.55 }}>
            {/* 카드 헤더 */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              {editing === w.id ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: 1 }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <input style={{ ...inputStyle, width: 200 }} value={editKeyword} onChange={(e) => setEditKeyword(e.target.value)} />
                    <span style={{ fontSize: 12, color: 'var(--txt-muted)' }}>🕗</span>
                    <input style={{ ...inputStyle, width: 150, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }} type="time" value={editTime} onChange={(e) => setEditTime(e.target.value)} />
                    <span style={{ fontSize: 12, color: 'var(--txt-muted)' }}>TOP</span>
                    <select style={{ ...inputStyle, width: 64, fontWeight: 600 }} value={editLimit} onChange={(e) => setEditLimit(Number(e.target.value))}>
                      {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
                    </select>
                    <button onClick={() => saveEdit(w)} style={{ padding: '6px 16px', fontSize: 12, fontWeight: 700, cursor: 'pointer', background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 8 }}>저장</button>
                    <button onClick={() => setEditing(null)} style={{ padding: '6px 12px', fontSize: 12, cursor: 'pointer', background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)', borderRadius: 8 }}>취소</button>
                  </div>
                  <DayPicker value={editDays} onChange={setEditDays} compact />
                </div>
              ) : (
                <>
                  <span
                    onClick={() => startEdit(w)}
                    title="클릭하여 키워드/요일/시간 편집"
                    style={{ fontSize: 15, fontWeight: 700, color: 'var(--txt)', cursor: 'pointer' }}
                  >
                    📰 {w.keyword}
                  </span>
                  <span
                    onClick={() => startEdit(w)}
                    title="클릭하여 키워드/요일/시간 편집"
                    style={{
                      fontSize: 12, color: 'var(--accent)', fontWeight: 600, cursor: 'pointer',
                      background: 'color-mix(in srgb, var(--accent) 12%, transparent)',
                      border: '1px solid color-mix(in srgb, var(--accent) 30%, transparent)',
                      borderRadius: 999, padding: '3px 10px',
                    }}
                  >
                    {scheduleText(w)} · TOP {w.limit_count ?? 10} · 편집
                  </span>
                  <button
                    onClick={() => toggleNotify(w)}
                    title="텔레그램 발송 켜기/끄기"
                    style={{ fontSize: 11, cursor: 'pointer', background: 'none', border: 'none', color: w.notify_telegram ? '#38bdf8' : 'var(--txt-dim)' }}
                  >
                    ✈️ {w.notify_telegram ? '알림 ON' : '알림 OFF'}
                  </button>
                </>
              )}
              <span style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
                <button onClick={() => handleFetchNow(w)} disabled={fetching === w.id}
                  style={{ padding: '4px 10px', fontSize: 12, cursor: 'pointer', background: 'rgba(16,185,129,0.12)', color: '#34d399', border: '1px solid rgba(16,185,129,0.3)', borderRadius: 6 }}>
                  {fetching === w.id ? '수집 중…' : '지금 수집'}
                </button>
                <button onClick={() => setExpanded(expanded === w.id ? null : w.id)}
                  style={{ padding: '4px 10px', fontSize: 12, cursor: 'pointer', background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)', borderRadius: 6 }}>
                  {expanded === w.id ? '접기 ▴' : `뉴스 ${w.last_items.length}건 ▾`}
                </button>
                {editing !== w.id && (
                  <button onClick={() => startEdit(w)}
                    style={{ padding: '4px 10px', fontSize: 12, cursor: 'pointer', background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)', borderRadius: 6 }}>
                    수정
                  </button>
                )}
                <button onClick={() => toggle(w)}
                  style={{ padding: '4px 10px', fontSize: 12, cursor: 'pointer', background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)', borderRadius: 6 }}>
                  {w.enabled ? '일시정지' : '재개'}
                </button>
                <button onClick={() => remove(w)}
                  style={{ padding: '4px 10px', fontSize: 12, cursor: 'pointer', background: 'rgba(239,68,68,0.08)', color: 'var(--error)', border: '1px solid rgba(239,68,68,0.25)', borderRadius: 6 }}>
                  삭제
                </button>
              </span>
            </div>

            <div style={{ display: 'flex', gap: 18, fontSize: 12, color: 'var(--txt-muted)', marginTop: 10 }}>
              <span>다음 수집: {w.enabled ? formatTs(w.next_run_at) : '일시정지'}</span>
              <span>마지막 수집: {formatTs(w.last_run_at)}</span>
            </div>

            {/* 뉴스 목록 */}
            {expanded === w.id && (
              <div style={{ marginTop: 14, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                {w.last_items.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>
                    아직 수집된 뉴스가 없습니다. "지금 수집"을 눌러보세요.
                  </div>
                ) : (
                  <ol style={{ margin: 0, paddingLeft: 22, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {w.last_items.map((it, i) => (
                      <li key={i} style={{ fontSize: 13, lineHeight: 1.5 }}>
                        <a
                          href={it.link}
                          target="_blank"
                          rel="noreferrer"
                          style={{ color: 'var(--txt)', textDecoration: 'none' }}
                          onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--accent)')}
                          onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--txt)')}
                        >
                          {it.title}
                        </a>
                        <span style={{ fontSize: 11, color: 'var(--txt-muted)', marginLeft: 6 }}>
                          {it.source}
                          {it.published && !isNaN(new Date(it.published).getTime()) &&
                            ` · ${new Date(it.published).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' })}`}
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            )}
          </div>
        ))
      )}
    </div>
  )
}
