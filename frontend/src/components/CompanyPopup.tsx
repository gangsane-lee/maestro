import { useMemo, useState } from 'react'
import { api, type StudyEntry } from '../api/client'
import { useEsc } from '../lib/useEsc'

// 기업 종합 팝업 — 상단: 요약/AI 종합 의견, 하단: 개별 메모(날짜순). 창 크기 조절 가능.
const sentColor = (s: string) => (s === 'bull' ? 'var(--pnl-up)' : s === 'bear' ? 'var(--pnl-down)' : 'var(--txt-muted)')
const sentIcon = (s: string) => (s === 'bull' ? '▲ 강세' : s === 'bear' ? '▼ 약세' : '· 중립')
const impColor = (n: number) => (n >= 5 ? '#ef4444' : n >= 4 ? '#fb923c' : n >= 3 ? '#fbbf24' : 'var(--txt-muted)')
const fmtDate = (ts: number) => new Date(ts * 1000).toLocaleDateString('ko-KR', { year: '2-digit', month: '2-digit', day: '2-digit' })

export default function CompanyPopup({ ticker, name, market, entries, onClose }: {
  ticker: string; name: string; market: string; entries: StudyEntry[]; onClose: () => void
}) {
  useEsc(true, onClose)
  const [synth, setSynth] = useState<string>('')
  const [synthBusy, setSynthBusy] = useState(false)
  const [synthErr, setSynthErr] = useState<string | null>(null)
  const [openBody, setOpenBody] = useState<Set<number>>(new Set())

  // 비-event 메모만, 최신순
  const notes = useMemo(
    () => entries.filter((e) => e.kind !== 'event').sort((a, b) => b.created_at - a.created_at),
    [entries])

  // 즉시 표시되는 휴리스틱 요약 (방향성 분포·중요도·최근일)
  const stat = useMemo(() => {
    const bull = notes.filter((e) => e.sentiment === 'bull').length
    const bear = notes.filter((e) => e.sentiment === 'bear').length
    const neu = notes.length - bull - bear
    const latest = notes[0]?.created_at
    const stance = bull > bear ? '강세 우위' : bear > bull ? '약세 우위' : '중립'
    return { bull, bear, neu, latest, stance }
  }, [notes])

  const genSynthesis = async () => {
    setSynthBusy(true); setSynthErr(null)
    try { const r = await api.synthesizeCompany(ticker); setSynth(r.synthesis) }
    catch (e) { setSynthErr(String(e).replace(/^Error:\s*/, '')) }
    finally { setSynthBusy(false) }
  }

  const toggleBody = (id: number) => setOpenBody((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n })

  return (
    <div onMouseDown={onClose} style={{ position: 'fixed', inset: 0, zIndex: 1300, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div onMouseDown={(e) => e.stopPropagation()} style={{
        width: 'min(720px, 92vw)', height: 'min(80vh, 760px)', minWidth: 360, minHeight: 320, maxWidth: '95vw', maxHeight: '92vh',
        resize: 'both', overflow: 'hidden', display: 'flex', flexDirection: 'column',
        background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 14, boxShadow: '0 24px 60px rgba(0,0,0,0.45)',
      }}>
        {/* 헤더 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '14px 18px', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
          {market && <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: market === 'KR' ? 'rgba(34,197,94,0.16)' : 'rgba(96,165,250,0.16)', color: market === 'KR' ? '#22c55e' : '#60a5fa' }}>{market === 'KR' ? '국장' : '미장'}</span>}
          <span style={{ fontSize: 17, fontWeight: 800, color: 'var(--txt)' }}>{name}</span>
          <span style={{ fontSize: 12, color: 'var(--txt-dim)' }}>{ticker} · {notes.length}건</span>
          <button onClick={onClose} style={{ marginLeft: 'auto', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--txt-muted)', fontSize: 18 }}>✕</button>
        </div>

        {/* 본문 (스크롤) */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '16px 18px' }}>
          {/* 상단: 종합 의견 */}
          <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 16px', marginBottom: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
              <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--txt)' }}>🧭 종합 의견</span>
              <span style={{ fontSize: 12, fontWeight: 700, color: stat.bull > stat.bear ? 'var(--pnl-up)' : stat.bear > stat.bull ? 'var(--pnl-down)' : 'var(--txt-muted)' }}>{stat.stance}</span>
              <button onClick={genSynthesis} disabled={synthBusy}
                style={{ marginLeft: 'auto', padding: '5px 12px', fontSize: 12, fontWeight: 700, cursor: synthBusy ? 'wait' : 'pointer', borderRadius: 7, border: '1px solid transparent', background: 'linear-gradient(135deg, var(--accent), var(--accent-p))', color: '#fff', opacity: synthBusy ? 0.6 : 1 }}>
                {synthBusy ? '생성 중…' : synth ? '🤖 다시 생성' : '🤖 AI 종합 생성'}
              </button>
            </div>
            <div style={{ display: 'flex', gap: 14, fontSize: 12, color: 'var(--txt-muted)', marginBottom: synth || synthErr ? 12 : 0 }}>
              <span style={{ color: 'var(--pnl-up)' }}>▲ 강세 {stat.bull}</span>
              <span style={{ color: 'var(--pnl-down)' }}>▼ 약세 {stat.bear}</span>
              <span>· 중립 {stat.neu}</span>
              {stat.latest && <span style={{ marginLeft: 'auto' }}>최근 {fmtDate(stat.latest)}</span>}
            </div>
            {synthErr && <div style={{ fontSize: 12, color: 'var(--error)' }}>{synthErr}</div>}
            {synth && <div style={{ fontSize: 13, color: 'var(--txt)', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{synth}</div>}
            {!synth && !synthErr && <div style={{ fontSize: 12, color: 'var(--txt-dim)' }}>‘AI 종합 생성’을 누르면 기존·신규 메모를 모두 고려한 종합 의견을 만듭니다.</div>}
          </div>

          {/* 하단: 개별 메모 (날짜순) */}
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--txt-muted)', marginBottom: 8 }}>📝 개별 기록 ({notes.length})</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {notes.map((e) => (
              <div key={e.id} style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 10, padding: '10px 13px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 11, color: 'var(--txt-dim)', fontVariantNumeric: 'tabular-nums' }}>{fmtDate(e.created_at)}</span>
                  <span style={{ fontSize: 11, fontWeight: 700, color: sentColor(e.sentiment) }}>{sentIcon(e.sentiment)}</span>
                  <span style={{ fontSize: 11, color: impColor(e.importance) }}>{'★'.repeat(Math.max(1, Math.min(5, e.importance)))}</span>
                  <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--txt)' }}>{e.title}</span>
                  {e.sector && <span style={{ fontSize: 10, color: 'var(--txt-muted)', background: 'var(--bg-surface)', borderRadius: 999, padding: '1px 8px' }}>{e.sector}</span>}
                  {e.body && <button onClick={() => toggleBody(e.id)} style={{ marginLeft: 'auto', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--accent-p)', fontSize: 11 }}>{openBody.has(e.id) ? '접기' : '본문'}</button>}
                </div>
                {e.summary && <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginTop: 4, lineHeight: 1.5 }}>{e.summary}</div>}
                {openBody.has(e.id) && e.body && <div style={{ fontSize: 12, color: 'var(--txt)', marginTop: 6, lineHeight: 1.6, whiteSpace: 'pre-wrap', borderTop: '1px solid var(--border)', paddingTop: 6 }}>{e.body}</div>}
                {(e.tags ?? []).length > 0 && <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 6 }}>{e.tags.map((t) => <span key={t} style={{ fontSize: 10, color: 'var(--txt-dim)', background: 'var(--bg-surface)', borderRadius: 999, padding: '1px 7px' }}>#{t}</span>)}</div>}
              </div>
            ))}
          </div>
        </div>
        <div style={{ fontSize: 10.5, color: 'var(--txt-dim)', padding: '6px 18px', borderTop: '1px solid var(--border)', flexShrink: 0 }}>우측 하단 모서리를 끌어 창 크기를 조절할 수 있습니다 · ESC로 닫기</div>
      </div>
    </div>
  )
}
