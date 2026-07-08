import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, type StudyEntry } from '../api/client'

// 증권 탭 — 보유 종목과 관련된 메모리북 노트를 모아 보여준다.
// tickers: 보유 종목의 정규화된 코드/티커(접미사 제거) 목록.
export default function RelatedStudyNotes({ tickers }: { tickers: string[] }) {
  const [items, setItems] = useState<StudyEntry[]>([])
  const navigate = useNavigate()
  const key = useMemo(() => [...new Set(tickers)].sort().join(','), [tickers])

  useEffect(() => {
    let alive = true
    if (!key) { setItems([]); return }
    const set = new Set(key.split(','))
    api.getStudyEntries({})
      .then((r) => { if (alive) setItems(r.items.filter((e) => e.ticker && set.has(e.ticker))) })
      .catch(() => { if (alive) setItems([]) })
    return () => { alive = false }
  }, [key])

  if (items.length === 0) return null

  const byTicker = new Map<string, StudyEntry[]>()
  for (const e of items) byTicker.set(e.ticker, [...(byTicker.get(e.ticker) ?? []), e])

  return (
    <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 16px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
        <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--txt)' }}>🧠 보유 종목 관련 메모리북 <span style={{ fontSize: 11, color: 'var(--txt-muted)', fontWeight: 400 }}>· {items.length}건</span></span>
        <button onClick={() => navigate('/memory')} style={{ padding: '4px 10px', fontSize: 11, cursor: 'pointer', borderRadius: 6, background: 'var(--bg-surface)', color: 'var(--txt-muted)', border: '1px solid var(--border)' }}>메모리북 열기 →</button>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {[...byTicker.entries()].map(([tkr, list]) => (
          <div key={tkr}>
            <div style={{ fontSize: 12, fontWeight: 800, color: '#60a5fa', marginBottom: 4 }}>{tkr} <span style={{ color: 'var(--txt-dim)', fontWeight: 400 }}>· {list.length}건</span></div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {list.slice(0, 5).map((e) => (
                <div key={e.id} style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 12.5 }}>
                  <span style={{ color: e.sentiment === 'bull' ? 'var(--pnl-up)' : e.sentiment === 'bear' ? 'var(--pnl-down)' : 'var(--txt-dim)' }}>{e.sentiment === 'bull' ? '▲' : e.sentiment === 'bear' ? '▼' : '·'}</span>
                  <span style={{ color: 'var(--txt)', fontWeight: 600 }}>{e.title}</span>
                  <span style={{ color: 'var(--txt-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.summary}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
