import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, type MissionSummary } from '../api/client'

export default function SearchPalette() {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<MissionSummary[]>([])
  const [sel, setSel] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const navigate = useNavigate()

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key === '/') {
        e.preventDefault()
        setOpen((v) => !v)
        return
      }
      if (open && e.key === 'Escape') {
        e.preventDefault()
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  useEffect(() => {
    if (open) {
      setQuery('')
      setSel(0)
      api.listMissions(100, 0).then(setResults).catch(console.error)
      setTimeout(() => inputRef.current?.focus(), 0)
    }
  }, [open])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return results.slice(0, 20)
    return results
      .filter((m) => m.mission.toLowerCase().includes(q))
      .slice(0, 20)
  }, [query, results])

  useEffect(() => {
    if (sel >= filtered.length) setSel(0)
  }, [filtered.length, sel])

  if (!open) return null

  const choose = (m: MissionSummary) => {
    setOpen(false)
    navigate(`/history?id=${m.id}`)
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="미션 검색"
      onClick={() => setOpen(false)}
      style={{
        position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)',
        display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
        paddingTop: '12vh', zIndex: 1000,
        animation: 'fadeIn 120ms var(--ease-out)',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 560, maxWidth: '90vw', maxHeight: '70vh',
          background: 'var(--bg-surface)', border: '1px solid var(--border)',
          borderRadius: 'var(--radius-lg)', overflow: 'hidden',
          boxShadow: 'var(--elev-3)',
          display: 'flex', flexDirection: 'column',
        }}
      >
        <div style={{ padding: 'var(--space-3) var(--space-4)', borderBottom: '1px solid var(--border)' }}>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(s + 1, filtered.length - 1)) }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)) }
              else if (e.key === 'Enter' && filtered[sel]) { e.preventDefault(); choose(filtered[sel]) }
            }}
            placeholder="미션 내용 검색…  (↑↓ 이동, Enter 열기, Esc 닫기)"
            aria-label="검색어"
            style={{
              width: '100%', background: 'transparent', border: 'none', outline: 'none',
              fontSize: 'var(--fs-lg)', color: 'var(--txt)',
              fontFamily: 'inherit',
            }}
          />
        </div>
        <div style={{ overflowY: 'auto', flex: 1 }}>
          {filtered.length === 0 && (
            <div style={{ padding: 'var(--space-5)', textAlign: 'center', color: 'var(--txt-muted)', fontSize: 'var(--fs-base)' }}>
              {query ? '일치하는 미션이 없습니다.' : '미션 기록을 불러오는 중...'}
            </div>
          )}
          {filtered.map((m, i) => (
            <div
              key={m.id}
              onClick={() => choose(m)}
              onMouseEnter={() => setSel(i)}
              style={{
                padding: 'var(--space-3) var(--space-4)',
                cursor: 'pointer',
                background: i === sel ? 'var(--surface-hover)' : 'transparent',
                borderLeft: i === sel ? '2px solid var(--accent)' : '2px solid transparent',
                display: 'flex', alignItems: 'baseline', gap: 'var(--space-3)',
                fontSize: 'var(--fs-md)',
              }}
            >
              <span style={{ color: m.success ? 'var(--success)' : 'var(--error)', fontSize: 'var(--fs-base)', flexShrink: 0 }}>
                {m.success ? '✓' : '✗'}
              </span>
              <span style={{ flex: 1, color: 'var(--txt)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {m.mission}
              </span>
              <span style={{ color: 'var(--txt-muted)', fontSize: 'var(--fs-xs)', flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
                ${m.total_cost.toFixed(3)}
              </span>
            </div>
          ))}
        </div>
        <div style={{
          padding: 'var(--space-2) var(--space-4)', borderTop: '1px solid var(--border)',
          fontSize: 'var(--fs-xs)', color: 'var(--txt-muted)',
          display: 'flex', justifyContent: 'space-between',
        }}>
          <span>Ctrl+/ 토글</span>
          <span>{filtered.length}건</span>
        </div>
      </div>
      <style>{`
        @keyframes fadeIn { from { opacity: 0 } to { opacity: 1 } }
      `}</style>
    </div>
  )
}
