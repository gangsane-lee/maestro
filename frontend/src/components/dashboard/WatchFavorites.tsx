import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, type TickerWatch } from '../../api/client'
import { STORAGE_KEYS, getJSON } from '../../lib/storage'
import { pnlColor } from '../../lib/format'
import { MarketBadge } from '../MarketBadge'

// 대시보드 관심 종목 — 즐겨찾기 섹터(증권 탭에서 ★ 지정)의 종목을 실시간 시세와 함께 요약.
// 즐겨찾기 섹터의 심볼만 시세를 호출해 yfinance 부하를 최소화(증권 탭과 동일 전략).
// 섹터는 페이지로 넘겨 보고(여러 섹터를 옆으로 나열), 각 섹터 내부 종목은 10개씩 페이지 넘김.

const SECTORS_PER_PAGE = 3
const STOCKS_PER_PAGE = 10

function fmtPrice(p: number | undefined, market?: string): string {
  if (p == null) return '—'
  if (market === 'US') return `$${p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  return p.toLocaleString('ko-KR', { maximumFractionDigits: 0 })
}
function fmtPct(p: number | undefined): string {
  if (p == null) return '—'
  return `${p >= 0 ? '+' : ''}${p.toFixed(2)}%`
}
const pageBtn = (disabled: boolean): CSSProperties => ({
  background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 6,
  color: 'var(--txt-muted)', width: 20, height: 20, lineHeight: 1, cursor: disabled ? 'default' : 'pointer',
  fontSize: 12, opacity: disabled ? 0.4 : 1,
})

export default function WatchFavorites() {
  const [items, setItems] = useState<TickerWatch[]>([])
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const [secPage, setSecPage] = useState(0)
  const [stkPage, setStkPage] = useState<Record<string, number>>({})
  const navigate = useNavigate()
  const favs = useMemo(() => getJSON<string[]>(STORAGE_KEYS.wlFavs, []), [])

  useEffect(() => {
    if (favs.length === 0) return
    let alive = true
    let syms: string[] | null = null  // null = 메타(섹터→심볼) 미확보
    // 메타 확보 실패 시 '시세 불러오는 중…'에 영구 고착되지 않도록 실패 표시 +
    // 같은 20초 tick에서 메타부터 자동 재시도한다.
    const tick = async () => {
      try {
        if (syms === null) {
          const r = await api.getWatchlist()
          if (!alive) return
          syms = r.items.filter((w) => w.sector && favs.includes(w.sector)).map((w) => w.symbol)
        }
        if (syms.length === 0) {
          if (alive) { setItems([]); setReady(true); setFailed(false) }
          return
        }
        const live = await api.getWatchlist(syms)
        if (alive) { setItems(live.items); setReady(true); setFailed(false) }
      } catch {
        if (alive) setFailed(true)
      }
    }
    tick()
    // 백그라운드 탭 스킵 — yfinance 경유 시세라 아무도 안 볼 때는 호출하지 않는다
    const timer = window.setInterval(() => { if (!document.hidden) tick() }, 20_000)
    return () => { alive = false; clearInterval(timer) }
  }, [favs])

  // 즐겨찾기 순서대로 섹터 그룹화 (앞쪽=즐겨찾기 순서)
  const groups = useMemo(() => {
    const m = new Map<string, TickerWatch[]>()
    for (const it of items) {
      const sec = it.sector || '기타'
      if (!favs.includes(sec)) continue
      m.set(sec, [...(m.get(sec) ?? []), it])
    }
    return favs.filter((s) => m.has(s)).map((s) => ({ sector: s, items: m.get(s)! }))
  }, [items, favs])

  // 섹터 페이지네이션
  const secPages = Math.max(1, Math.ceil(groups.length / SECTORS_PER_PAGE))
  useEffect(() => { setSecPage((p) => Math.min(p, secPages - 1)) }, [secPages])
  const safeSecPage = Math.min(secPage, secPages - 1)
  const visibleSectors = groups.slice(safeSecPage * SECTORS_PER_PAGE, safeSecPage * SECTORS_PER_PAGE + SECTORS_PER_PAGE)

  if (favs.length === 0) return null  // 즐겨찾기 없으면 위젯 자체를 숨김

  const setSp = (sec: string, fn: (p: number) => number) =>
    setStkPage((m) => ({ ...m, [sec]: Math.max(0, fn(m[sec] ?? 0)) }))

  return (
    <div className="section-card wl-fav-card">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14 }}>
        <h3 style={{ margin: 0 }}>⭐ 관심 종목</h3>
        <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>즐겨찾기 섹터 {groups.length || favs.length}</span>
        {secPages > 1 && (
          <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 10, color: 'var(--txt-dim)' }}>섹터</span>
            <button onClick={() => setSecPage((p) => Math.max(0, p - 1))} disabled={safeSecPage === 0} style={pageBtn(safeSecPage === 0)} aria-label="이전 섹터">‹</button>
            <span style={{ fontSize: 11, color: 'var(--txt-muted)', fontVariantNumeric: 'tabular-nums' }}>{safeSecPage + 1}/{secPages}</span>
            <button onClick={() => setSecPage((p) => Math.min(secPages - 1, p + 1))} disabled={safeSecPage >= secPages - 1} style={pageBtn(safeSecPage >= secPages - 1)} aria-label="다음 섹터">›</button>
          </span>
        )}
        <button onClick={() => navigate('/portfolio')}
          style={{ marginLeft: secPages > 1 ? 0 : 'auto', padding: '4px 12px', fontSize: 12, cursor: 'pointer', borderRadius: 7, background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)' }}>
          증권 탭 →
        </button>
      </div>
      {!ready ? (
        <div style={{ fontSize: 12, color: failed ? 'var(--error)' : 'var(--txt-muted)' }}>
          {failed ? '시세를 불러오지 못했습니다 — 20초마다 자동 재시도합니다.' : '시세 불러오는 중…'}
        </div>
      ) : groups.length === 0 ? (
        <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>
          즐겨찾기 섹터에 종목이 없습니다 — 증권 탭에서 종목을 추가하세요.
        </div>
      ) : (
        <div className="wl-fav-grid">
          {visibleSectors.map((g) => {
            const stkPages = Math.max(1, Math.ceil(g.items.length / STOCKS_PER_PAGE))
            const safeSp = Math.min(stkPage[g.sector] ?? 0, stkPages - 1)
            const pageItems = g.items.slice(safeSp * STOCKS_PER_PAGE, safeSp * STOCKS_PER_PAGE + STOCKS_PER_PAGE)
            return (
              <div key={g.sector} className="wl-fav-sector">
                <div className="wl-fav-sector-head" style={{ display: 'flex', alignItems: 'center' }}>
                  <span>{g.sector} <span>· {g.items.length}</span></span>
                  {stkPages > 1 && (
                    <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 4 }}>
                      <button onClick={() => setSp(g.sector, (p) => p - 1)} disabled={safeSp === 0} style={pageBtn(safeSp === 0)} aria-label="이전">‹</button>
                      <span style={{ fontSize: 10, color: 'var(--txt-dim)', fontWeight: 500, fontVariantNumeric: 'tabular-nums' }}>{safeSp + 1}/{stkPages}</span>
                      <button onClick={() => setSp(g.sector, (p) => p + 1)} disabled={safeSp >= stkPages - 1} style={pageBtn(safeSp >= stkPages - 1)} aria-label="다음">›</button>
                    </span>
                  )}
                </div>
                <div className="wl-fav-rows">
                  {pageItems.map((it) => (
                      <div key={it.id} className="wl-fav-row">
                        <MarketBadge market={it.market} size="sm" />
                        <span className="wl-fav-name" title={it.symbol}>{it.label || it.name || it.symbol}</span>
                        <span className="wl-fav-price">{fmtPrice(it.price, it.market)}</span>
                        <span className="wl-fav-pct" style={{ color: it.change_pct == null ? 'var(--txt-dim)' : pnlColor(it.change_pct) }}>
                          {fmtPct(it.change_pct)}
                        </span>
                      </div>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
