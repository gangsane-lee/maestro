import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { api, type HeatStock, type HeatStockGroup, type PriceHistory } from '../api/client'
import { useEsc } from '../lib/useEsc'
import { MarketBadge } from './MarketBadge'

// TradingView 스타일 종목 히트맵 — squarified 트리맵(섹터 → 종목, 면적=시총, 색=일간 등락).
// 타일 클릭 → 기업 정보 팝업(현재가·등락·시총·1개월 차트), ESC/배경 클릭으로 닫기.

const UP = '#089981'    // TradingView 상승 녹색
const DOWN = '#f23645'  // TradingView 하락 적색
const FLAT = '#787b86'

function tileColor(pct: number | null | undefined): string {
  if (pct == null) return 'color-mix(in srgb, var(--txt-dim) 14%, var(--bg-surface))'
  if (Math.abs(pct) < 0.03) return `color-mix(in srgb, ${FLAT} 30%, var(--bg-surface))`
  const base = pct > 0 ? UP : DOWN
  const mix = 30 + Math.min(Math.abs(pct) / 3, 1) * 52  // ±3% 이상 = 최대 채도
  return `color-mix(in srgb, ${base} ${mix}%, var(--bg-surface))`
}
const fmtPct = (p: number | null | undefined) => (p == null ? '—' : `${p >= 0 ? '+' : '−'}${Math.abs(p).toFixed(2)}%`)
const fmtPrice = (p: number | null | undefined, market: string) =>
  p == null ? '—' : market === 'KR' ? `${p.toLocaleString('ko-KR')}원` : `$${p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

// ── squarified 트리맵 (Bruls et al.) — 정사각형에 가까운 타일 배치 ────────────────
interface TmRect<T> { x: number; y: number; w: number; h: number; item: T }

function squarify<T>(items: T[], value: (t: T) => number,
                     x: number, y: number, w: number, h: number): TmRect<T>[] {
  const sorted = items.filter((i) => value(i) > 0).sort((a, b) => value(b) - value(a))
  const total = sorted.reduce((s, i) => s + value(i), 0)
  if (!total || w <= 1 || h <= 1) return []
  const scale = (w * h) / total
  const areas = sorted.map((i) => value(i) * scale)
  const out: TmRect<T>[] = []

  const worst = (from: number, to: number, len: number): number => {
    let sum = 0, mx = 0, mn = Infinity
    for (let k = from; k < to; k++) { sum += areas[k]; mx = Math.max(mx, areas[k]); mn = Math.min(mn, areas[k]) }
    const s2 = sum * sum, l2 = len * len
    return Math.max((l2 * mx) / s2, s2 / (l2 * mn))
  }

  let i0 = 0
  let rx = x, ry = y, rw = w, rh = h
  while (i0 < sorted.length) {
    const len = Math.min(rw, rh)
    let end = i0 + 1
    let best = worst(i0, end, len)
    while (end < sorted.length) {
      const t = worst(i0, end + 1, len)
      if (t > best) break
      best = t; end++
    }
    let rowArea = 0
    for (let k = i0; k < end; k++) rowArea += areas[k]
    const thick = rowArea / len
    let off = 0
    for (let k = i0; k < end; k++) {
      const cell = areas[k] / thick
      if (rw >= rh) out.push({ x: rx, y: ry + off, w: thick, h: cell, item: sorted[k] })
      else out.push({ x: rx + off, y: ry, w: cell, h: thick, item: sorted[k] })
      off += cell
    }
    if (rw >= rh) { rx += thick; rw -= thick } else { ry += thick; rh -= thick }
    i0 = end
  }
  return out
}

// ── 기업 정보 팝업 (클릭 → 상세, ESC 닫기) ──────────────────────────────────────
function CompanyInfoPopup({ stock, onClose }: { stock: HeatStock; onClose: () => void }) {
  useEsc(true, onClose)
  const [hist, setHist] = useState<PriceHistory | null>(null)
  useEffect(() => {
    let alive = true
    api.getHistory(stock.yahoo, '1mo').then((r) => { if (alive) setHist(r) }).catch(() => { if (alive) setHist({ symbol: stock.yahoo, range: '1mo', points: [], error: '조회 실패' }) })
    return () => { alive = false }
  }, [stock.yahoo])

  const up = (stock.change_pct ?? 0) >= 0
  const color = stock.change_pct == null ? 'var(--txt-muted)' : up ? UP : DOWN

  // 1개월 종가 라인 차트 (SVG)
  const chart = useMemo(() => {
    const pts = hist?.points ?? []
    if (pts.length < 2) return null
    const W = 440, H = 120, PAD = 6
    const vals = pts.map((p) => p[1])
    const min = Math.min(...vals), max = Math.max(...vals)
    const span = max - min || 1
    const px = (i: number) => PAD + (i / (pts.length - 1)) * (W - PAD * 2)
    const py = (v: number) => H - PAD - ((v - min) / span) * (H - PAD * 2)
    const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${px(i).toFixed(1)} ${py(p[1]).toFixed(1)}`).join(' ')
    const trendUp = vals[vals.length - 1] >= vals[0]
    const c = trendUp ? UP : DOWN
    return (
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: 'block', background: 'var(--bg-surface)', borderRadius: 10 }}>
        <path d={`${line} L ${px(pts.length - 1)} ${H - PAD} L ${px(0)} ${H - PAD} Z`} fill={c} opacity="0.12" />
        <path d={line} fill="none" stroke={c} strokeWidth="2" strokeLinejoin="round" />
        <circle cx={px(pts.length - 1)} cy={py(vals[vals.length - 1])} r="3" fill={c} />
        <text x={PAD} y={12} style={{ fontSize: 10, fill: 'var(--txt-dim)' }}>{max.toLocaleString()}</text>
        <text x={PAD} y={H - 10} style={{ fontSize: 10, fill: 'var(--txt-dim)' }}>{min.toLocaleString()}</text>
      </svg>
    )
  }, [hist])

  return (
    <div onMouseDown={onClose} style={{ position: 'fixed', inset: 0, zIndex: 1300, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div onMouseDown={(e) => e.stopPropagation()} className="fade-pop" style={{
        width: 'min(500px, 92vw)', background: 'var(--bg-surface)', border: '1px solid var(--border)',
        borderRadius: 14, boxShadow: '0 24px 60px rgba(0,0,0,0.45)', overflow: 'hidden',
      }}>
        {/* 헤더 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
          <MarketBadge market={stock.market} size="sm" />
          <span style={{ fontSize: 16, fontWeight: 800, color: 'var(--txt)' }}>{stock.name}</span>
          <span style={{ fontSize: 12, color: 'var(--txt-dim)' }}>{stock.symbol} · {stock.sector}</span>
          <button onClick={onClose} aria-label="닫기" style={{ marginLeft: 'auto', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--txt-muted)', fontSize: 18 }}>✕</button>
        </div>

        <div style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* 현재가 + 등락 */}
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 26, fontWeight: 800, color: 'var(--txt)', fontVariantNumeric: 'tabular-nums' }}>
              {fmtPrice(stock.price, stock.market)}
            </span>
            <span style={{ fontSize: 16, fontWeight: 800, color }}>
              {stock.change_pct == null ? '—' : `${up ? '▲' : '▼'} ${Math.abs(stock.change_pct).toFixed(2)}%`}
            </span>
            <span style={{ marginLeft: 'auto', fontSize: 11.5, color: 'var(--txt-muted)' }}>전일 대비</span>
          </div>

          {/* 시총 · 거래량 */}
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12, color: 'var(--txt-muted)', background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 8, padding: '5px 12px' }}>
              시가총액 <b style={{ color: 'var(--txt)' }}>{stock.cap_label}</b>
            </span>
            {stock.volume != null && (
              <span style={{ fontSize: 12, color: 'var(--txt-muted)', background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 8, padding: '5px 12px' }}>
                거래량 <b style={{ color: 'var(--txt)' }}>{Math.round(stock.volume).toLocaleString('ko-KR')}주</b>
              </span>
            )}
          </div>

          {/* 1개월 차트 */}
          <div>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--txt-muted)', marginBottom: 6 }}>최근 1개월 종가</div>
            {hist === null ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, height: 120, background: 'var(--bg-surface)', borderRadius: 10, color: 'var(--txt-muted)', fontSize: 12 }}>
                <span className="maestro-spinner" aria-hidden style={{ width: 16, height: 16, borderWidth: 3 }} />
                차트 불러오는 중…
              </div>
            ) : chart ?? (
              <div style={{ fontSize: 12, color: 'var(--txt-muted)', padding: '20px 0', textAlign: 'center' }}>차트 데이터를 불러오지 못했습니다.</div>
            )}
          </div>
        </div>

        <div style={{ fontSize: 10.5, color: 'var(--txt-dim)', padding: '8px 18px', borderTop: '1px solid var(--border)' }}>ESC 또는 바깥 클릭으로 닫기</div>
      </div>
    </div>
  )
}

// ── 히트맵 본체 ──────────────────────────────────────────────────────────────
const SECTOR_HEAD = 17  // 섹터 라벨 스트립 높이(px)

export default function StockHeatmap() {
  const [groups, setGroups] = useState<HeatStockGroup[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [sel, setSel] = useState('sp500')
  const [selected, setSelected] = useState<HeatStock | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const [boxW, setBoxW] = useState(0)

  useEffect(() => {
    let alive = true
    const load = () => api.getStockHeatmap()
      .then((r) => {
        if (!alive) return
        const next = r.available ? r.groups : []
        // 내용 동일 시 참조 유지 — squarified 재계산 + 수백 개 타일 재조정 방지
        setGroups((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
        setFailed(!r.available)
      })
      .catch(() => { if (alive) { setGroups([]); setFailed(true) } })
    load()
    const id = window.setInterval(() => { if (!document.hidden) load() }, 60_000)
    return () => { alive = false; clearInterval(id) }
  }, [])

  // 컨테이너 폭 추적 — 트리맵을 실제 픽셀 공간에서 계산 (글자 크기 판단 정확)
  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    const ro = new ResizeObserver((es) => { for (const e of es) setBoxW(e.contentRect.width) })
    ro.observe(el)
    setBoxW(el.clientWidth)
    return () => ro.disconnect()
  }, [groups])

  const group = useMemo(() => (groups ?? []).find((g) => g.key === sel), [groups, sel])

  // 2단 트리맵: 섹터(시총 합) → 종목
  const tiles = useMemo(() => {
    if (!group || boxW < 100) return { sectors: [] as { name: string; rect: TmRect<string>; stocks: TmRect<HeatStock>[]; headed: boolean }[], height: 0 }
    const H = Math.max(380, Math.min(640, boxW * 0.56))
    const bySector = new Map<string, HeatStock[]>()
    for (const s of group.stocks) bySector.set(s.sector, [...(bySector.get(s.sector) ?? []), s])
    const sectorItems = [...bySector.entries()].map(([name, stocks]) => ({
      name, stocks, total: stocks.reduce((a, s) => a + s.weight, 0),
    }))
    const secRects = squarify(sectorItems, (s) => s.total, 0, 0, boxW, H)
    const sectors = secRects.map((sr) => {
      const headed = sr.h > 46 && sr.w > 64
      const inner = squarify(sr.item.stocks, (s) => s.weight,
        sr.x + 1, sr.y + (headed ? SECTOR_HEAD : 1), Math.max(0, sr.w - 2), Math.max(0, sr.h - (headed ? SECTOR_HEAD : 1) - 1))
      return { name: sr.item.name, rect: { ...sr, item: sr.item.name }, stocks: inner, headed }
    })
    return { sectors, height: H }
  }, [group, boxW])

  const chipBtn = (active: boolean): CSSProperties => ({
    padding: '5px 16px', fontSize: 12.5, fontWeight: 800, cursor: 'pointer', borderRadius: 999,
    border: `1px solid ${active ? 'transparent' : 'var(--border)'}`,
    background: active ? 'linear-gradient(135deg, var(--accent), var(--accent-p))' : 'var(--bg-surface)',
    color: active ? '#fff' : 'var(--txt-muted)',
  })

  return (
    <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 16px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--txt)' }}>🗺 스탁 히트맵</span>
        <span style={{ display: 'flex', gap: 6 }}>
          {(groups ?? []).map((g) => (
            <button key={g.key} style={chipBtn(sel === g.key)} onClick={() => setSel(g.key)}>{g.title}</button>
          ))}
        </span>
        <span style={{ marginLeft: 'auto', fontSize: 10.5, color: 'var(--txt-dim)' }}>
          면적=시가총액 · 색=일간 등락 · 클릭=기업 정보 · 60초 갱신
        </span>
      </div>

      <div ref={boxRef} style={{ position: 'relative', width: '100%', height: tiles.height || 380 }}>
        {groups === null ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, height: '100%', color: 'var(--txt-muted)', fontSize: 12.5 }}>
            <span className="maestro-spinner" aria-hidden style={{ width: 18, height: 18, borderWidth: 3 }} />
            히트맵 불러오는 중…
          </div>
        ) : failed || !group ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--txt-muted)', fontSize: 12.5 }}>
            히트맵 데이터를 불러오지 못했습니다 — 60초마다 자동 재시도합니다.
          </div>
        ) : (
          tiles.sectors.map((sec) => (
            <div key={sec.name}>
              {/* 섹터 컨테이너 + 라벨 */}
              <div style={{
                position: 'absolute', left: sec.rect.x, top: sec.rect.y, width: sec.rect.w, height: sec.rect.h,
                border: '1px solid var(--bg-card)', boxSizing: 'border-box', pointerEvents: 'none',
              }} />
              {sec.headed && (
                <div style={{
                  position: 'absolute', left: sec.rect.x + 2, top: sec.rect.y + 1, width: sec.rect.w - 4, height: SECTOR_HEAD - 2,
                  fontSize: 10, fontWeight: 700, color: 'var(--txt-muted)', display: 'flex', alignItems: 'center',
                  whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                }}>{sec.name} ›</div>
              )}
              {sec.stocks.map((t) => {
                const s = t.item
                // 더 작은 타일까지 정보 표시 — 단계별: 티커/명 → +등락% → +현재가 → +시총
                const showText = t.w > 34 && t.h > 20
                const showPct = t.w > 44 && t.h > 32
                const showName = t.w > 86 && t.h > 52
                const showPrice = t.w > 96 && t.h > 74
                const showCap = t.w > 120 && t.h > 96
                const fs = Math.max(8.5, Math.min(20, Math.sqrt(t.w * t.h) / 7))
                return (
                  <button key={s.symbol} onClick={() => setSelected(s)}
                    title={`${s.name} (${s.symbol}) · ${fmtPrice(s.price, s.market)} · ${fmtPct(s.change_pct)} · 시총 ${s.cap_label}`}
                    style={{
                      position: 'absolute', left: t.x + 1, top: t.y + 1, width: Math.max(1, t.w - 2), height: Math.max(1, t.h - 2),
                      background: tileColor(s.change_pct), border: 'none', borderRadius: 3, cursor: 'pointer',
                      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                      overflow: 'hidden', padding: 0, transition: 'filter 0.15s ease, transform 0.15s ease',
                    }}
                    onMouseEnter={(e) => { e.currentTarget.style.filter = 'brightness(1.18)'; e.currentTarget.style.zIndex = '2' }}
                    onMouseLeave={(e) => { e.currentTarget.style.filter = ''; e.currentTarget.style.zIndex = '' }}>
                    {showText && (
                      <>
                        <span style={{ fontSize: fs, fontWeight: 800, color: '#fff', textShadow: '0 1px 2px rgba(0,0,0,0.35)', lineHeight: 1.1, maxWidth: '94%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {s.market === 'KR' ? s.name : s.symbol}
                        </span>
                        {showName && s.market === 'US' && (
                          <span style={{ fontSize: Math.max(8, fs * 0.55), color: 'rgba(255,255,255,0.85)', textShadow: '0 1px 2px rgba(0,0,0,0.3)', maxWidth: '94%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {s.name}
                          </span>
                        )}
                        {showPct && (
                          <span style={{ fontSize: Math.max(8.5, fs * 0.68), fontWeight: 700, color: 'rgba(255,255,255,0.95)', textShadow: '0 1px 2px rgba(0,0,0,0.35)', fontVariantNumeric: 'tabular-nums' }}>
                            {fmtPct(s.change_pct)}
                          </span>
                        )}
                        {showPrice && (
                          <span style={{ fontSize: Math.max(8, fs * 0.5), color: 'rgba(255,255,255,0.85)', textShadow: '0 1px 2px rgba(0,0,0,0.3)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                            {fmtPrice(s.price, s.market)}
                          </span>
                        )}
                        {showCap && (
                          <span style={{ fontSize: Math.max(7.5, fs * 0.44), color: 'rgba(255,255,255,0.7)', textShadow: '0 1px 2px rgba(0,0,0,0.3)', whiteSpace: 'nowrap' }}>
                            시총 {s.cap_label}
                          </span>
                        )}
                      </>
                    )}
                  </button>
                )
              })}
            </div>
          ))
        )}
      </div>

      {selected && <CompanyInfoPopup stock={selected} onClose={() => setSelected(null)} />}
    </div>
  )
}
