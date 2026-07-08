import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, type StudyEntry } from '../../api/client'
import StudyCalendar from '../StudyCalendar'
import { MarketBadge } from '../MarketBadge'

// 대시보드용 메모리북 요약 — 캘린더 + 주요 기업별 노트(◀▶로 넘기기).
export default function MemoryBookDigest() {
  const [events, setEvents] = useState<StudyEntry[]>([])
  const [entries, setEntries] = useState<StudyEntry[]>([])
  const [idx, setIdx] = useState(0)
  const navigate = useNavigate()

  useEffect(() => {
    let alive = true
    Promise.all([api.getStudyCalendar('', ''), api.getStudyEntries({})])
      .then(([c, e]) => { if (alive) { setEvents(c.items); setEntries(e.items) } })
      .catch(() => { /* 위젯은 실패 시 숨김 */ })
    return () => { alive = false }
  }, [])

  const companies = useMemo(() => {
    const m = new Map<string, StudyEntry[]>()
    for (const e of entries) if (e.ticker && e.kind !== 'event') m.set(e.ticker, [...(m.get(e.ticker) ?? []), e])
    return [...m.entries()].map(([ticker, notes]) => ({
      ticker, notes,
      name: notes[0]?.ticker_name || ticker,
      market: notes[0]?.ticker_market || '',
    }))
  }, [entries])

  if (events.length === 0 && entries.length === 0) return null  // 데이터 없으면 표시 안 함

  const cur = companies.length ? companies[idx % companies.length] : null
  const go = (d: number) => setIdx((i) => (companies.length ? (i + d + companies.length) % companies.length : 0))
  const sentMark = (s: string) => (s === 'bull' ? '▲' : s === 'bear' ? '▼' : '·')
  const sentColor = (s: string) => (s === 'bull' ? 'var(--pnl-up)' : s === 'bear' ? 'var(--pnl-down)' : 'var(--txt-dim)')

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', margin: '4px 0 10px' }}>
        <h3 style={{ margin: 0 }}>🧠 메모리북</h3>
        <button onClick={() => navigate('/memory')} style={{ padding: '4px 12px', fontSize: 12, cursor: 'pointer', borderRadius: 7, background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)' }}>열기 →</button>
      </div>
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div style={{ flex: '2 1 420px', minWidth: 300 }}><StudyCalendar events={events} /></div>
        <div style={{ flex: '1 1 280px', minWidth: 260, background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 16px', alignSelf: 'stretch' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
            <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--txt)' }}>🏢 기업별 메모</span>
            {companies.length > 0 && (
              <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
                <button onClick={() => go(-1)} style={navBtn}>‹</button>
                <span style={{ fontSize: 11, color: 'var(--txt-dim)', minWidth: 36, textAlign: 'center' }}>{(idx % companies.length) + 1}/{companies.length}</span>
                <button onClick={() => go(1)} style={navBtn}>›</button>
              </span>
            )}
          </div>
          {!cur ? (
            <div style={{ fontSize: 12, color: 'var(--txt-muted)', padding: '20px 0', textAlign: 'center' }}>종목 관련 메모가 없습니다.</div>
          ) : (
            <div>
              <div style={{ fontSize: 14, fontWeight: 800, color: '#60a5fa', marginBottom: 8 }}>
                {cur.market && <span style={{ marginRight: 6 }}><MarketBadge market={cur.market} size="sm" /></span>}
                {cur.name} <span style={{ fontSize: 11, color: 'var(--txt-dim)', fontWeight: 400 }}>· {cur.notes.length}건</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 280, overflowY: 'auto' }}>
                {cur.notes.slice(0, 8).map((e) => (
                  <div key={e.id} style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--bg-surface)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ color: sentColor(e.sentiment) }}>{sentMark(e.sentiment)}</span>
                      <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--txt)' }}>{e.title}</span>
                    </div>
                    {e.summary && <div style={{ fontSize: 11.5, color: 'var(--txt-muted)', marginTop: 3, lineHeight: 1.45 }}>{e.summary}</div>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

const navBtn = { width: 24, height: 24, borderRadius: 6, cursor: 'pointer', background: 'var(--bg-surface)', color: 'var(--txt-muted)', border: '1px solid var(--border)', fontSize: 13 } as const
