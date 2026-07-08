import { type Ref, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, type MarketIndex } from '../api/client'
import { ThemeContext } from '../App'

// 하단 고정 시세 티커 — 증권 대시보드의 시장 지수를 왼쪽으로 천천히 흐르게(마퀴) 표시.
// 한 세트 너비를 측정해 일정 속도(px/s)를 유지하므로 항목 수·창 크기와 무관하게 자연스럽다.
// 콘텐츠를 두 벌 이어 붙이고 -50% 이동 → 이음매 없는 무한 루프. 마우스 올리면 일시정지.

const SPEED_PX_S = 42  // 흐름 속도(px/초) — 느리고 자연스럽게

function fmtNum(v: number | null, max = 2): string {
  if (v == null) return '—'
  return v.toLocaleString('en-US', { maximumFractionDigits: max, minimumFractionDigits: max })
}

export default function MarketTicker() {
  const { theme } = useContext(ThemeContext)
  const [items, setItems] = useState<MarketIndex[]>([])
  const halfRef = useRef<HTMLDivElement>(null)
  const [duration, setDuration] = useState(60)

  // 시장 지수 로드 + 60초 폴링 (증권 대시보드와 동일 소스)
  useEffect(() => {
    let alive = true
    const sig = (xs: MarketIndex[]) => xs.map((it) => `${it.symbol}:${it.price}:${it.change}`).join('|')
    const load = () =>
      api.getMarketIndices()
        .then((r) => {
          if (!alive) return
          const next = r.groups.flatMap((g) => g.items).filter((it) => it.price != null)
          // 값이 동일하면 같은 배열을 유지 → 불필요한 재렌더·재측정으로 마퀴가 튀는 것 방지.
          setItems((prev) => (sig(prev) === sig(next) ? prev : next))
        })
        .catch(() => {})
    load()
    const id = setInterval(() => { if (!document.hidden) load() }, 60_000)
    return () => { alive = false; clearInterval(id) }
  }, [])

  // 한 세트 너비 측정 → duration = 너비 / 속도 (일정 속도 유지). 창 리사이즈/항목 변경 시 재측정.
  useLayoutEffect(() => {
    const measure = () => {
      const w = halfRef.current?.scrollWidth ?? 0
      if (w <= 0) return
      const next = Math.max(20, Math.round(w / SPEED_PX_S))
      // 미세 폭 변동(한 자릿수 가격 변화 등)엔 duration을 다시 쓰지 않아 위치 점프 방지.
      setDuration((d) => (Math.abs(d - next) < 1 ? d : next))
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [items])

  if (items.length === 0) return <div className="market-ticker" aria-hidden />

  const col = theme === 'light' ? { up: '#dc2626', down: '#2563eb' } : { up: '#f87171', down: '#60a5fa' }

  const renderSet = (prefix: string, ref?: Ref<HTMLDivElement>) => (
    <div className="ticker-set" ref={ref} aria-hidden={prefix === 'b'}>
      {items.map((it, i) => {
        const chg = it.change ?? 0
        const c = chg === 0 ? 'var(--txt-muted)' : chg > 0 ? col.up : col.down
        const arrow = chg > 0 ? '▲' : chg < 0 ? '▼' : '·'
        const pct = it.change_pct == null ? '—' : `${it.change_pct > 0 ? '+' : ''}${it.change_pct.toFixed(2)}%`
        return (
          <span key={`${prefix}-${i}`} className="ticker-item">
            <span className="ticker-name">{it.name}</span>
            <span className="ticker-price">{fmtNum(it.price)}</span>
            <span style={{ color: c, fontWeight: 700 }}>{arrow} {fmtNum(it.change)}</span>
            <span style={{ color: c }}>({pct})</span>
          </span>
        )
      })}
    </div>
  )

  return (
    <div className="market-ticker" title="증권 대시보드 시장 지수 · 마우스를 올리면 멈춤">
      <div className="ticker-track" style={{ animationDuration: `${duration}s` }}>
        {renderSet('a', halfRef)}
        {renderSet('b')}
      </div>
    </div>
  )
}
