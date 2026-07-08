import Chart, { ArgumentAxis, CommonSeriesSettings, Font as ChartFont, Grid, Label as ChartLabel, Legend as ChartLegend, Series as LineSeries, Tooltip as ChartTooltip, ValueAxis } from 'devextreme-react/chart'
import DateBox from 'devextreme-react/date-box'
import PieChart, { Series as PieSeries, Label, Connector, Legend, Tooltip as PieTooltip, Font } from 'devextreme-react/pie-chart'
import { type CSSProperties, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, type AssetSnapshot, type CryptoSentiment, type HoldingSnapshot, type MarketIndex, type MarketSentiment, type NightEstimateTile, type StockQuote, type StockSearchResult, type TickerWatch } from '../api/client'
import { ThemeContext } from '../App'
import CnnFearGreedGauge from './FearGreedGauge'
import LoadingOverlay from './LoadingOverlay'
import MarketPulse from './MarketPulse'
import RelatedStudyNotes from './RelatedStudyNotes'
import { MarketBadge, MarketStateText, marketStateColor } from './MarketBadge'
import { fmtKRW, fmtPct, pnlColor } from '../lib/format'
import { localDate } from '../lib/date'
import { KR_SESSIONS, US_SESSIONS, currentSession, endLabel, hhmm, type Session } from '../lib/marketSessions'

// ── Types ─────────────────────────────────────────────────────────────────────

interface Holding {
  id?: number
  symbol: string
  name: string | null
  market: 'KR' | 'US'
  quantity: number
  avg_price: number
  current_price: number
  eval_amount: number
  eval_pnl: number
  pnl_rate: number
  eval_amount_krw?: number
  eval_pnl_krw?: number
  purchase_amount_krw?: number
  purchase_fx?: number
  day_change?: number
  day_change_pct?: number
  day_pnl_krw?: number
  sector?: string
  live?: boolean
  market_label?: string  // 정규장/프리장/애프터장/장마감 (시세 보강 시 채움)
  market_state?: string
}

interface Balance {
  total_deposit: number
  eval_amount: number
  eval_pnl: number
  pnl_rate: number
  purchase_amount?: number
  cash_deposit?: number
  cash_krw?: number
  cash_usd?: number
  total_asset?: number
  usd_krw?: number
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const POLL_INTERVAL_MS = 8_000

function fmtAmount(n: number, market: 'KR' | 'US'): string {
  if (market === 'US') {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(n)
  }
  return new Intl.NumberFormat('ko-KR', {
    style: 'currency',
    currency: 'KRW',
    maximumFractionDigits: 0,
  }).format(n)
}

function fmtPrice(n: number, market: 'KR' | 'US'): string {
  if (market === 'US') {
    // 미국장 매입가/현재가는 소수점 4자리까지 (저가 ETF·소수점 단가 대응)
    return `$${new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(n)}`
  }
  return new Intl.NumberFormat('ko-KR').format(Math.round(n)) + '원'
}


// ── Summary Card ──────────────────────────────────────────────────────────────

interface SummaryCardProps {
  label: string
  value: string
  valueColor?: string
  sub?: string
  hint?: string   // 금액 구성 설명 (자산 탭 카드와 동일 형식)
  strong?: boolean   // 검정 볼드 테두리 강조
  onMove?: (dir: number) => void  // 좌우 위치 이동(◀▶)
  order?: number   // CSS flex order — 카드 좌우 재배치
}

function SummaryCard({ label, value, valueColor, sub, hint, strong, order }: SummaryCardProps) {
  return (
    <div
      title={hint}
      style={{
        flex: '1 1 160px',
        minWidth: 140,
        order,
        background: 'var(--bg-card)',
        border: strong ? '2px solid var(--txt)' : '1px solid var(--border)',
        borderRadius: 12,
        padding: '16px 20px',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <span style={{ flex: 1, fontSize: 11, color: 'var(--txt-muted)', fontWeight: strong ? 800 : 500, letterSpacing: '0.4px', textTransform: 'uppercase' }}>
          {label}
        </span>
      </span>
      <span style={{ fontSize: 18, fontWeight: 700, color: valueColor ?? 'var(--txt)', fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.3px' }}>
        {value}
      </span>
      {sub && (
        <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>{sub}</span>
      )}
      {hint && (
        <span style={{ fontSize: 10.5, color: 'var(--txt-dim)', lineHeight: 1.4 }}>{hint}</span>
      )}
    </div>
  )
}

// ── Holdings Table ────────────────────────────────────────────────────────────

interface HoldingsTableProps {
  holdings: Holding[]
  editId: number | null
  editQty: string
  editAvg: string
  editFx: string  // 매입환율 입력 (US 전용)
  usdKrw: number  // 미국장 평가손익 원화 환산용 (0이면 환산 생략)
  totalKrw: number  // 비중(%) 계산용 — 전체 보유 원화 평가액 합
  onEditQty: (v: string) => void
  onEditAvg: (v: string) => void
  onEditFx: (v: string) => void
  onStartEdit: (h: Holding) => void
  onCancelEdit: () => void
  onSaveEdit: (h: Holding) => void
  onDelete: (h: Holding) => void
}

const EDIT_INPUT: React.CSSProperties = {
  width: 90, padding: '4px 7px', fontSize: 12, textAlign: 'right',
  background: 'var(--bg-surface)', color: 'var(--txt)',
  border: '1px solid var(--accent)', borderRadius: 5, fontVariantNumeric: 'tabular-nums',
}
const ICON_BTN: React.CSSProperties = {
  background: 'none', border: 'none', cursor: 'pointer', fontSize: 15, padding: '2px 6px',
  color: 'var(--txt-muted)',
}

const TH_STYLE: React.CSSProperties = {
  padding: '10px 12px',
  fontSize: 11,
  fontWeight: 600,
  color: 'var(--txt-muted)',
  textAlign: 'right',
  whiteSpace: 'nowrap',
  letterSpacing: '0.3px',
  textTransform: 'uppercase',
  borderBottom: '1px solid var(--border)',
}

const TD_STYLE: React.CSSProperties = {
  padding: '10px 12px',
  fontSize: 12,
  textAlign: 'right',
  fontVariantNumeric: 'tabular-nums',
  borderBottom: '1px solid var(--border)',
}

// 보유 종목 이름 셀 — 마우스오버 시 해당 종목 간이 라인 차트
// 표시 규칙: 국장(KR)=회사명(주), 코드(보조) · 미장(US)=티커(주), 회사명(보조)
function holdingDisplay(h: Holding): { primary: string; secondary: string } {
  const ticker = String(h.symbol ?? '').split('.')[0]
  const name = (h.name ?? '').trim()
  if (h.market === 'US') {
    return { primary: ticker || name, secondary: name && name !== ticker ? name : '' }
  }
  // KR: 회사명 우선(코드/심볼과 같으면 코드만)
  const isCodeLike = !name || name === h.symbol || name === ticker
  return { primary: isCodeLike ? ticker : name, secondary: ticker }
}

function HoldingNameCell({ h }: { h: Holding }) {
  const { theme } = useContext(ThemeContext)
  const tc = trendColors(theme)
  const hc = useHoverChart(h.symbol)
  const disp = holdingDisplay(h)
  return (
    <td style={{ ...TD_STYLE, textAlign: 'left' }}>
      <div ref={hc.ref} onMouseEnter={hc.onMouseEnter} onMouseLeave={hc.onMouseLeave} style={{ cursor: 'help' }}>
        <div style={{ fontWeight: 600, color: 'var(--txt)' }}>{disp.primary}</div>
        <div style={{ fontSize: 10, color: 'var(--txt-muted)', marginTop: 2 }}>
          {disp.secondary}{disp.secondary && h.live === false ? ' · ' : ''}{h.live === false && <span style={{ color: 'var(--warn)' }}>시세 지연</span>}
        </div>
      </div>
      {hc.open && hc.pos && (
        <ChartPopup pos={hc.pos} name={h.name ?? h.symbol} upColor={tc.up} downColor={tc.down} pts={hc.pts} />
      )}
    </td>
  )
}

function HoldingsTable(p: HoldingsTableProps) {
  const { holdings, editId } = p
  if (holdings.length === 0) {
    return (
      <div style={{ padding: '24px 0', color: 'var(--txt-muted)', fontSize: 13, textAlign: 'center' }}>
        보유 종목이 없습니다. 아래 "＋ 종목 추가"로 등록하세요.
      </div>
    )
  }

  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', minWidth: 1180, borderCollapse: 'collapse', fontSize: 12, tableLayout: 'fixed' }}>
        <colgroup>
          <col style={{ width: 190 }} />
          <col style={{ width: 64 }} />
          <col style={{ width: 92 }} />
          <col style={{ width: 100 }} />
          <col style={{ width: 88 }} />
          <col style={{ width: 100 }} />
          <col style={{ width: 84 }} />
          <col style={{ width: 130 }} />
          <col style={{ width: 120 }} />
          <col style={{ width: 80 }} />
          <col style={{ width: 72 }} />
          <col style={{ width: 76 }} />
        </colgroup>
        <thead>
          <tr>
            <th style={{ ...TH_STYLE, textAlign: 'left' }}>종목명</th>
            <th style={TH_STYLE}>시장</th>
            <th style={TH_STYLE}>잔고</th>
            <th style={TH_STYLE}>매입가</th>
            <th style={TH_STYLE}>매입환율</th>
            <th style={TH_STYLE}>현재가</th>
            <th style={TH_STYLE}>당일</th>
            <th style={TH_STYLE}>평가금액(원화)</th>
            <th style={TH_STYLE}>평가손익</th>
            <th style={TH_STYLE}>수익률</th>
            <th style={TH_STYLE}>비중</th>
            <th style={TH_STYLE}>관리</th>
          </tr>
        </thead>
        <tbody>
          {holdings.map((h) => {
            const pnlCol = pnlColor(h.eval_pnl)
            const editing = editId != null && h.id === editId
            return (
              <tr
                key={h.id ?? h.symbol}
                style={{ transition: 'background var(--dur-fast) var(--ease-out)', background: editing ? 'var(--surface-hover)' : '' }}
              >
                <HoldingNameCell h={h} />
                <td style={TD_STYLE}>
                  <span style={{
                    fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 999,
                    background: h.market === 'US' ? 'rgba(59,130,246,0.12)' : 'rgba(16,185,129,0.10)',
                    color: h.market === 'US' ? '#60a5fa' : '#34d399',
                    border: `1px solid ${h.market === 'US' ? 'rgba(59,130,246,0.25)' : 'rgba(16,185,129,0.2)'}`,
                  }}>{h.market}</span>
                </td>
                {editing ? (
                  <>
                    <td style={TD_STYLE}>
                      <input
                        style={EDIT_INPUT}
                        value={p.editQty}
                        inputMode="decimal"
                        placeholder={h.market === 'US' ? '수량 (소수 가능)' : '수량'}
                        onChange={(e) => p.onEditQty(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') p.onSaveEdit(h); if (e.key === 'Escape') p.onCancelEdit() }}
                        aria-label="잔고 수량"
                      />
                    </td>
                    <td style={TD_STYLE}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                        {h.market === 'US' && (
                          <span style={{ fontSize: 11, color: 'var(--txt-muted)', flexShrink: 0 }}>$</span>
                        )}
                        <input
                          style={{ ...EDIT_INPUT, width: h.market === 'US' ? 100 : 90 }}
                          value={p.editAvg}
                          inputMode="decimal"
                          placeholder={h.market === 'US' ? 'USD 단가' : '원 단가'}
                          onChange={(e) => p.onEditAvg(e.target.value)}
                          onKeyDown={(e) => { if (e.key === 'Enter') p.onSaveEdit(h); if (e.key === 'Escape') p.onCancelEdit() }}
                          aria-label="평균 매입가"
                        />
                      </div>
                    </td>
                  </>
                ) : (
                  <>
                    <td style={{ ...TD_STYLE, color: 'var(--txt)' }}>
                      {h.market === 'US'
                        ? h.quantity.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 4 })
                        : h.quantity.toLocaleString('ko-KR')}
                    </td>
                    <td style={{ ...TD_STYLE, color: 'var(--txt-muted)' }}>{fmtPrice(h.avg_price, h.market)}</td>
                  </>
                )}
                {/* 매입환율 (US 전용) — 0/미설정이면 현재환율 적용 */}
                <td style={{ ...TD_STYLE, color: 'var(--txt-muted)' }}>
                  {h.market !== 'US' ? '—' : editing ? (
                    <input
                      style={{ ...EDIT_INPUT, width: 84 }}
                      value={p.editFx}
                      inputMode="decimal"
                      placeholder="현재환율"
                      onChange={(e) => p.onEditFx(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') p.onSaveEdit(h); if (e.key === 'Escape') p.onCancelEdit() }}
                      aria-label="매입환율"
                    />
                  ) : h.purchase_fx ? (
                    `₩${h.purchase_fx.toLocaleString('ko-KR', { maximumFractionDigits: 1 })}`
                  ) : (
                    <span style={{ opacity: 0.55 }}>현재환율</span>
                  )}
                </td>
                <td style={{ ...TD_STYLE, color: 'var(--txt)' }}>
                  <div>{fmtPrice(h.current_price, h.market)}</div>
                  {h.market_label && (
                    <div style={{ fontSize: 10, fontWeight: 600, marginTop: 2, color: marketStateColor(h.market_label) }}>
                      {h.market_label}
                    </div>
                  )}
                </td>
                <td style={{ ...TD_STYLE, color: h.day_change_pct != null ? pnlColor(h.day_change_pct) : 'var(--txt-muted)', fontWeight: 600 }}>
                  {h.day_change_pct == null ? '—' : (
                    <>
                      <div>{h.day_change_pct >= 0 ? '▲' : '▼'} {Math.abs(h.day_change_pct).toFixed(2)}%</div>
                      {h.day_change != null && <div style={{ fontSize: 11, fontWeight: 700, opacity: 0.9 }}>{h.day_change >= 0 ? '+' : '−'}{fmtChgAmt(h.day_change, h.market)}</div>}
                    </>
                  )}
                </td>
                <td style={{ ...TD_STYLE, color: 'var(--txt)', fontWeight: 600 }}>
                  {fmtKRW(h.eval_amount_krw ?? (h.market === 'US' ? h.eval_amount * p.usdKrw : h.eval_amount))}
                </td>
                <td style={{ ...TD_STYLE, color: pnlCol, fontWeight: 600 }}>
                  <div>{h.eval_pnl >= 0 ? '+' : ''}{fmtAmount(h.eval_pnl, h.market)}</div>
                  {h.market === 'US' && (h.eval_pnl_krw != null || p.usdKrw > 0) && (
                    <div style={{ fontSize: 11.5, color: pnlCol, fontWeight: 700, marginTop: 2 }}>
                      {h.eval_pnl >= 0 ? '+' : ''}{fmtKRW(h.eval_pnl_krw ?? h.eval_pnl * p.usdKrw)}
                    </div>
                  )}
                </td>
                <td style={{ ...TD_STYLE, color: pnlCol, fontWeight: 700 }}>{fmtPct(h.pnl_rate)}</td>
                <td style={{ ...TD_STYLE, color: 'var(--txt-muted)' }}>
                  {p.totalKrw > 0 ? `${(((h.eval_amount_krw ?? 0) / p.totalKrw) * 100).toFixed(1)}%` : '—'}
                </td>
                <td style={TD_STYLE}>
                  {editing ? (
                    <span style={{ whiteSpace: 'nowrap' }}>
                      <button style={{ ...ICON_BTN, color: 'var(--success)' }} title="저장" onClick={() => p.onSaveEdit(h)}>저장</button>
                      <button style={ICON_BTN} title="취소" onClick={p.onCancelEdit}>✕</button>
                    </span>
                  ) : (
                    <span style={{ whiteSpace: 'nowrap' }}>
                      <button style={ICON_BTN} title="수정" onClick={() => p.onStartEdit(h)}>✏️</button>
                      <button style={{ ...ICON_BTN, color: 'var(--error)' }} title="삭제" onClick={() => p.onDelete(h)}>🗑️</button>
                    </span>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
// ── 종목 추가 팝업 ──────────────────────────────────────────────────────────────
// 검색 → 결과 클릭 → 하단에 시세 상세 + 수량/매입가 입력 → 추가/취소.
// 선택 종목은 검색으로 이미 검증됐으므로 추가 시 즉시 반영된다.
function AddHoldingModal({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const [q, setQ] = useState('')
  const [results, setResults] = useState<StockSearchResult[]>([])
  const [searching, setSearching] = useState(false)
  const [sel, setSel] = useState<StockSearchResult | null>(null)
  const [quote, setQuote] = useState<StockQuote | null>(null)
  const [loadingQuote, setLoadingQuote] = useState(false)
  const [qty, setQty] = useState('')
  const [avg, setAvg] = useState('')
  const [fx, setFx] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  // 검색 디바운스 (300ms)
  useEffect(() => {
    const term = q.trim()
    if (!term) { setResults([]); setSearching(false); return }
    setSearching(true)
    const id = setTimeout(() => {
      api.searchStocks(term)
        .then((r) => setResults(r.items))
        .catch(() => setResults([]))
        .finally(() => setSearching(false))
    }, 300)
    return () => clearTimeout(id)
  }, [q])

  // ESC로 닫기
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const pick = async (s: StockSearchResult) => {
    setSel(s); setQuote(null); setErr(null); setLoadingQuote(true)
    try {
      const qd = await api.getStockQuote(s.symbol)
      setQuote(qd)
      if (qd.current_price && !avg) setAvg(String(qd.current_price))  // 매입가 기본값 = 현재가
    } catch { setQuote(null) } finally { setLoadingQuote(false) }
  }

  const submit = async () => {
    if (!sel) { setErr('종목을 먼저 선택하세요'); return }
    const nq = Number(qty), na = Number(avg)
    if (!Number.isFinite(nq) || nq <= 0) { setErr('수량을 올바르게 입력하세요'); return }
    if (!Number.isFinite(na) || na < 0) { setErr('매입가를 올바르게 입력하세요'); return }
    const nfx = fx.trim() === '' ? 0 : Number(fx)
    if (!Number.isFinite(nfx) || nfx < 0) { setErr('매입환율은 0 이상이어야 합니다'); return }
    setSubmitting(true); setErr(null)
    try {
      const res = await fetch('/api/portfolio/holdings', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: sel.symbol, name: sel.name, market: sel.market,
          quantity: nq, avg_price: na, purchase_fx: sel.market === 'US' ? nfx : 0,
        }),
      })
      if (!res.ok) throw new Error((await res.json()).detail || res.statusText)
      onAdded(); onClose()
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, '')); setSubmitting(false)
    }
  }

  const overlay: CSSProperties = {
    position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(2px)',
    display: 'flex', alignItems: 'flex-start', justifyContent: 'center', zIndex: 1000, padding: '8vh 16px',
  }
  const modal: CSSProperties = {
    width: '100%', maxWidth: 540, maxHeight: '84vh', display: 'flex', flexDirection: 'column',
    background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 14,
    boxShadow: '0 20px 60px rgba(0,0,0,0.5)', overflow: 'hidden',
  }
  const inp: CSSProperties = {
    width: '100%', padding: '10px 12px', fontSize: 14, background: 'var(--bg-card)',
    color: 'var(--txt)', border: '1px solid var(--border)', borderRadius: 8,
  }
  const numInp: CSSProperties = { ...inp, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }

  return createPortal(
    <div style={overlay} onClick={onClose}>
      <div style={modal} onClick={(e) => e.stopPropagation()}>
        {/* 헤더 */}
        <div style={{ display: 'flex', alignItems: 'center', padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
          <span style={{ fontSize: 15, fontWeight: 800, color: 'var(--txt)' }}>＋ 종목 추가</span>
          <button onClick={onClose} style={{ marginLeft: 'auto', background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, color: 'var(--txt-muted)' }}>✕</button>
        </div>

        {/* 본문 (스크롤) */}
        <div style={{ padding: '16px 18px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* 1) 검색 */}
          <div>
            <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--txt-muted)', textTransform: 'uppercase', letterSpacing: 0.4 }}>① 종목 검색</label>
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="회사명·티커·코드 (예: 삼성전자, AAPL, 005930)"
              style={{ ...inp, marginTop: 6 }} />
          </div>

          {/* 2) 결과 목록 */}
          {q.trim() && (
            <div style={{ border: '1px solid var(--border)', borderRadius: 8, maxHeight: 220, overflowY: 'auto', background: 'var(--bg-card)' }}>
              {searching && results.length === 0 ? (
                <div style={{ padding: '14px', fontSize: 12.5, color: 'var(--txt-muted)', textAlign: 'center' }}>검색 중…</div>
              ) : results.length === 0 ? (
                <div style={{ padding: '14px', fontSize: 12.5, color: 'var(--txt-muted)', textAlign: 'center' }}>검색 결과가 없습니다.</div>
              ) : (
                results.map((s) => {
                  const active = sel?.symbol === s.symbol
                  return (
                    <div key={s.symbol} onClick={() => pick(s)}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px', cursor: 'pointer',
                        borderBottom: '1px solid var(--border)',
                        background: active ? 'color-mix(in srgb, var(--accent) 14%, transparent)' : 'transparent',
                      }}>
                      <span style={{
                        fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 999, flexShrink: 0,
                        background: s.market === 'US' ? 'rgba(59,130,246,0.12)' : 'rgba(16,185,129,0.10)',
                        color: s.market === 'US' ? '#60a5fa' : '#34d399',
                      }}>{s.market}</span>
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--txt)' }}>{s.name}</span>
                        <span style={{ fontSize: 11, color: 'var(--txt-muted)', marginLeft: 6 }}>{s.symbol}{s.exchange ? ` · ${s.exchange}` : ''}</span>
                      </span>
                      {active && <span style={{ fontSize: 12, color: 'var(--accent)' }}>✓</span>}
                    </div>
                  )
                })
              )}
            </div>
          )}

          {/* 3) 선택 종목 상세 + 입력 */}
          {sel && (
            <div style={{ border: '1px solid var(--accent)', borderRadius: 10, padding: '14px', background: 'var(--bg-card)', display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{
                  fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 999,
                  background: sel.market === 'US' ? 'rgba(59,130,246,0.12)' : 'rgba(16,185,129,0.10)',
                  color: sel.market === 'US' ? '#60a5fa' : '#34d399',
                }}>{sel.market}</span>
                <span style={{ fontSize: 15, fontWeight: 800, color: 'var(--txt)' }}>{sel.name}</span>
                <span style={{ fontSize: 12, color: 'var(--txt-muted)' }}>{sel.symbol}</span>
              </div>
              {/* 시세 상세 */}
              <div style={{ display: 'flex', gap: 18, fontSize: 12.5, flexWrap: 'wrap' }}>
                {loadingQuote ? (
                  <span style={{ color: 'var(--txt-muted)' }}>시세 불러오는 중…</span>
                ) : quote && !quote.error ? (
                  <>
                    <span style={{ color: 'var(--txt-muted)' }}>현재가 <b style={{ color: 'var(--txt)', marginLeft: 4 }}>{fmtPrice(quote.current_price ?? 0, sel.market)}</b></span>
                    {quote.day_change_pct != null && (
                      <span style={{ color: 'var(--txt-muted)' }}>당일
                        <b style={{ color: pnlColor(quote.day_change_pct), marginLeft: 4 }}>
                          {quote.day_change_pct >= 0 ? '▲' : '▼'} {Math.abs(quote.day_change_pct).toFixed(2)}%
                        </b>
                      </span>
                    )}
                    {quote.market_label && <span style={{ color: marketStateColor(quote.market_label), fontWeight: 600 }}>{quote.market_label}</span>}
                    {quote.sector && <span style={{ color: 'var(--txt-dim)' }}>{quote.sector}</span>}
                  </>
                ) : (
                  <span style={{ color: 'var(--warn)' }}>시세 정보를 가져오지 못했습니다 (추가는 가능)</span>
                )}
              </div>
              {/* 수량 · 매입가 · 매입환율(US) */}
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <label style={{ flex: '1 1 120px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>수량 {sel.market === 'US' && '(소수 가능)'}</span>
                  <input value={qty} onChange={(e) => setQty(e.target.value)} inputMode="decimal" placeholder="0" style={numInp}
                    onKeyDown={(e) => { if (e.key === 'Enter') submit() }} />
                </label>
                <label style={{ flex: '1 1 120px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>매입가 ({sel.market === 'US' ? 'USD' : '원'})</span>
                  <input value={avg} onChange={(e) => setAvg(e.target.value)} inputMode="decimal" placeholder="0" style={numInp}
                    onKeyDown={(e) => { if (e.key === 'Enter') submit() }} />
                </label>
                {sel.market === 'US' && (
                  <label style={{ flex: '1 1 120px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>매입환율 (선택)</span>
                    <input value={fx} onChange={(e) => setFx(e.target.value)} inputMode="decimal" placeholder="현재환율" style={numInp}
                      onKeyDown={(e) => { if (e.key === 'Enter') submit() }} />
                  </label>
                )}
              </div>
            </div>
          )}

          {err && <div style={{ fontSize: 12.5, color: 'var(--error)', padding: '8px 10px', borderRadius: 6, background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.25)' }}>{err}</div>}
        </div>

        {/* 푸터 — 추가 / 취소 */}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', padding: '12px 18px', borderTop: '1px solid var(--border)' }}>
          <button onClick={onClose}
            style={{ padding: '9px 18px', fontSize: 13, fontWeight: 700, cursor: 'pointer', borderRadius: 8, background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)' }}>
            취소
          </button>
          <button onClick={submit} disabled={!sel || submitting} className="dash-btn-accent"
            style={{ padding: '9px 22px', fontSize: 13, fontWeight: 700, opacity: (!sel || submitting) ? 0.5 : 1 }}>
            {submitting ? '추가 중…' : '추가'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

// ── Main Component ────────────────────────────────────────────────────────────

async function fetchJSON<T>(path: string): Promise<T> {
  const res = await fetch(path)
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
  return res.json() as Promise<T>
}

// 백엔드는 {items: [...]} 봉투로 응답 — 배열이 직접 오는 경우도 방어
function unwrapItems<T>(data: unknown): T[] {
  if (Array.isArray(data)) return data as T[]
  const items = (data as { items?: T[] } | null)?.items
  return Array.isArray(items) ? items : []
}

const EMPTY_BALANCE: Balance = { total_deposit: 0, eval_amount: 0, eval_pnl: 0, pnl_rate: 0 }
// 증권 요약 카드 기본 순서 (좌우 이동 시 localStorage에 저장)
// 요약 카드 표시 순서 — 총자산을 맨 앞, 예수금(cash)은 당일손익(daypnl)과 현금비중(cashpct) 사이
const PF_CARD_KEYS = ['total', 'eval', 'buy', 'pnl', 'rate', 'daypnl', 'cash', 'cashpct', 'count']

export default function PortfolioTab({ onLock }: { onLock?: () => void } = {}) {
  const { theme } = useContext(ThemeContext)
  const [subTab, setSubTab] = useState<'dashboard' | 'assets' | 'watchlist' | 'market' | 'data'>('dashboard')
  const [holdings, setHoldings] = useState<Holding[]>([])
  const [balance, setBalance] = useState<Balance>(EMPTY_BALANCE)
  const [indexGroups, setIndexGroups] = useState<{ key: string; items: MarketIndex[] }[]>([])
  const [sentiment, setSentiment] = useState<MarketSentiment | null>(null)
  const [cryptoSent, setCryptoSent] = useState<CryptoSentiment | null>(null)
  // 예수금 입력 (원화/달러 구분)
  const [editingCash, setEditingCash] = useState(false)
  const [cashKrwInput, setCashKrwInput] = useState('')
  const [cashUsdInput, setCashUsdInput] = useState('')
  const [loadingHoldings, setLoadingHoldings] = useState(true)
  const [loadingBalance, setLoadingBalance] = useState(true)
  const [errorHoldings, setErrorHoldings] = useState<string | null>(null)
  const [errorBalance, setErrorBalance] = useState<string | null>(null)
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  // 요약 카드 좌우 순서 (localStorage 영속)
  const [cardOrder, setCardOrder] = useState<string[]>(() => {
    try { const o = JSON.parse(localStorage.getItem('maestro_pf_card_order') || '[]'); return Array.isArray(o) ? o : [] } catch { return [] }
  })
  const moveCard = useCallback((key: string, dir: number) => {
    setCardOrder((prev) => {
      const base = prev.length ? [...prev] : [...PF_CARD_KEYS]
      const i = base.indexOf(key)
      if (i < 0) return prev
      const j = i + dir
      if (j < 0 || j >= base.length) return prev
      ;[base[i], base[j]] = [base[j], base[i]]
      try { localStorage.setItem('maestro_pf_card_order', JSON.stringify(base)) } catch { /* ignore */ }
      return base
    })
  }, [])

  // 편집/추가 상태
  const [editId, setEditId] = useState<number | null>(null)
  const [editQty, setEditQty] = useState('')
  const [editAvg, setEditAvg] = useState('')
  const [editFx, setEditFx] = useState('')   // 매입환율 (US 전용)
  const [showAddModal, setShowAddModal] = useState(false)
  const [mutError, setMutError] = useState<string | null>(null)

  const fetchHoldings = useCallback(async (force = false) => {
    try {
      // force=true(수동 새로고침): 서버 시세 캐시를 비우고 강제 재조회
      const data = await fetchJSON<unknown>('/api/portfolio/holdings' + (force ? '?refresh=1' : ''))
      const next = unwrapItems<Holding>(data)
      // 내용이 같으면 기존 배열 참조 유지 — 8초 틱마다 파생 useMemo 체인과
      // devextreme 차트 dataSource가 통째로 리바인드되는 것을 막는다
      setHoldings((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
      setErrorHoldings(null)
      setLastUpdated(new Date())
    } catch (e) {
      setErrorHoldings(String(e))
    } finally {
      setLoadingHoldings(false)
    }
  }, [])

  const fetchBalance = useCallback(async () => {
    try {
      const data = await fetchJSON<Balance>('/api/portfolio/balance')
      setBalance((prev) => (JSON.stringify(prev) === JSON.stringify(data) ? prev : data))
      setErrorBalance(null)
    } catch (e) {
      setErrorBalance(String(e))
    } finally {
      setLoadingBalance(false)
    }
  }, [])

  const fetchIndices = useCallback(async (force = false) => {
    try {
      const data = await api.getMarketIndices(force)
      setIndexGroups((prev) => (JSON.stringify(prev) === JSON.stringify(data.groups) ? prev : data.groups))
    } catch { /* 지수 실패는 무시 (보유 정보는 별개) */ }
  }, [])

  // 심리지수(CNN F&G·크립토)는 백엔드 10분 캐시 — 8초 틱에 묶지 않고 10분 주기로 분리
  const fetchSentiments = useCallback(() => {
    api.getSentiment().then(setSentiment).catch(() => {})
    api.getCryptoSentiment().then(setCryptoSent).catch(() => {})
  }, [])

  const saveCash = useCallback(async () => {
    const krw = Number(cashKrwInput.replace(/,/g, ''))
    const usd = Number(cashUsdInput.replace(/,/g, ''))
    if (!Number.isFinite(krw) || krw < 0 || !Number.isFinite(usd) || usd < 0) return
    try {
      await api.setDeposit({ amount_krw: krw, amount_usd: usd })
      setEditingCash(false)
      fetchBalance()
    } catch { /* 무시 */ }
  }, [cashKrwInput, cashUsdInput, fetchBalance])

  // 수동 새로고침 — 서버 시세 캐시를 비우고 보유종목·잔고·지수·심리지수를 모두 강제 재조회.
  const refreshAll = useCallback(async () => {
    setLoadingHoldings(true)
    await fetchHoldings(true)   // refresh=1 → 캐시 비움 + 보유종목 재조회
    fetchBalance(); fetchIndices(true); fetchSentiments()
  }, [fetchHoldings, fetchBalance, fetchIndices, fetchSentiments])

  // 보유종목·잔고·지수를 실제로 표시하는 서브탭에서만 8초 폴링 — watchlist/market/data는
  // 자체 폴러가 있어 백그라운드로 3중 호출을 계속 돌릴 이유가 없다.
  const needsHoldingsPoll = subTab === 'dashboard' || subTab === 'assets'

  // Mount/서브탭 복귀: 즉시 로드 후 일정 주기로 보유종목·잔고·지수를 함께 폴링(준실시간).
  // 잔고(총평가·총자산)도 매 틱 갱신해야 시세 변동이 합계에 반영된다.
  // 창이 숨겨진(최소화/비활성) 동안엔 폴링을 생략해 호출·부하를 아끼고, 다시 보이면 즉시 최신화.
  useEffect(() => {
    if (!needsHoldingsPoll) return
    fetchBalance()
    fetchIndices()
    fetchHoldings()

    const tick = () => {
      if (document.hidden) return
      fetchHoldings(); fetchBalance(); fetchIndices()
    }
    timerRef.current = setInterval(tick, POLL_INTERVAL_MS)
    const onVisible = () => { if (!document.hidden) { fetchHoldings(); fetchBalance(); fetchIndices() } }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      if (timerRef.current !== null) clearInterval(timerRef.current)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [fetchBalance, fetchHoldings, fetchIndices, needsHoldingsPoll])

  // 심리지수 — 10분 주기 (백엔드 캐시와 동일 신선도)
  useEffect(() => {
    fetchSentiments()
    const id = setInterval(() => { if (!document.hidden) fetchSentiments() }, 10 * 60_000)
    return () => clearInterval(id)
  }, [fetchSentiments])

  // ── 편집/추가/삭제 핸들러 ──────────────────────────────────────────────────
  const startEdit = useCallback((h: Holding) => {
    setEditId(h.id ?? null)
    setEditQty(String(h.quantity))
    setEditAvg(String(h.avg_price))
    setEditFx(h.purchase_fx ? String(h.purchase_fx) : '')
    setMutError(null)
  }, [])

  const saveEdit = useCallback(async (h: Holding) => {
    if (h.id == null) return
    const q = Number(editQty), a = Number(editAvg)
    if (!Number.isFinite(q) || !Number.isFinite(a) || q < 0 || a < 0) {
      setMutError('수량·평단가는 0 이상의 숫자여야 합니다'); return
    }
    // 매입환율: US만, 빈값이면 0(현재환율 폴백). 음수/비정상은 거부
    const fx = editFx.trim() === '' ? 0 : Number(editFx)
    if (!Number.isFinite(fx) || fx < 0) {
      setMutError('매입환율은 0 이상의 숫자여야 합니다'); return
    }
    try {
      await fetch(`/api/portfolio/holdings/${h.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quantity: q, avg_price: a, purchase_fx: h.market === 'US' ? fx : 0 }),
      })
      setEditId(null)
      fetchHoldings(); fetchBalance()
    } catch (e) {
      setMutError(String(e))
    }
  }, [editQty, editAvg, editFx, fetchHoldings, fetchBalance])

  const removeHolding = useCallback(async (h: Holding) => {
    if (h.id == null) return
    if (!window.confirm(`${h.name ?? h.symbol} 보유종목을 삭제할까요?`)) return
    try {
      await fetch(`/api/portfolio/holdings/${h.id}`, { method: 'DELETE' })
      fetchHoldings(); fetchBalance()
    } catch (e) {
      setMutError(String(e))
    }
  }, [fetchHoldings, fetchBalance])

  // Derived: compute total buy amount from holdings for summary
  const totalBuyAmount = holdings.reduce((acc, h) => acc + h.avg_price * h.quantity, 0)
  // 당일 손익(원화) — 보유종목 당일 등락 합산
  const dayPnl = holdings.reduce((acc, h) => acc + (h.day_pnl_krw ?? 0), 0)
  const hasDayPnl = holdings.some((h) => h.day_pnl_krw != null && h.day_pnl_krw !== 0)
  // 현금 비중 — 예수금 / 총자산
  const cashPct = balance.total_asset ? ((balance.cash_deposit ?? 0) / balance.total_asset) * 100 : 0
  // 비중(%) 계산용 — 전체 보유 원화 평가액 합
  const totalHoldingKrw = holdings.reduce((acc, h) => acc + (h.eval_amount_krw ?? 0), 0)

  // OR — 한쪽만 먼저 끝나면 0원 잔고/빈 보유목록이 잠깐 보이던 문제 방지:
  // 두 호출이 모두 완료될 때까지 데이터를 표시하지 않는다.
  const isLoading = loadingHoldings || loadingBalance

  if (isLoading) {
    return <LoadingOverlay label="증권 정보를 불러오는 중…" />
  }

  const anyError = errorHoldings || errorBalance
  const hasKR = holdings.some((h) => h.market === 'KR')
  const hasUS = holdings.some((h) => h.market === 'US')
  // 카드 표시 순서 — PF_CARD_KEYS 고정(좌우 이동 기능 제거됨)
  const ordOf = (k: string) => PF_CARD_KEYS.indexOf(k)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24, paddingBottom: 64 }}>

      {/* 종목 추가 팝업 */}
      {showAddModal && (
        <AddHoldingModal
          onClose={() => setShowAddModal(false)}
          onAdded={() => { fetchHoldings(true); fetchBalance() }}
        />
      )}

      {/* 상단 바 — 마지막 새로고침 시각 + LOCK */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <span style={{ fontSize: 12, color: 'var(--txt-muted)' }}>
          {lastUpdated
            ? `마지막 새로고침 ${lastUpdated.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
            : '갱신 대기 중'}
          <span style={{ marginLeft: 8, color: 'var(--txt-muted)', opacity: 0.7 }}>· 8초 자동 갱신</span>
        </span>
        {onLock && (
          <button
            onClick={onLock}
            title="잠금 — 화면을 404 위장으로 전환"
            style={{
              marginLeft: 'auto', padding: '6px 16px', fontSize: 12, fontWeight: 700,
              cursor: 'pointer', borderRadius: 8,
              background: 'rgba(239,68,68,0.1)', color: 'var(--error)',
              border: '1px solid rgba(239,68,68,0.3)',
            }}
          >
            🔒 LOCK
          </button>
        )}
      </div>

      {/* 증권 서브탭 — 대시보드 / 자산 */}
      <div style={{ display: 'flex', gap: 8 }}>
        {([['dashboard', '📊 대시보드'], ['market', '🌡 시장 수급'], ['watchlist', '⭐ 관심종목'], ['assets', '💼 자산'], ['data', '📈 데이터']] as const).map(([k, label]) => (
          <button
            key={k}
            onClick={() => setSubTab(k)}
            style={{
              padding: '8px 18px', fontSize: 13, fontWeight: 700, cursor: 'pointer', borderRadius: 10,
              border: `1px solid ${subTab === k ? 'transparent' : 'var(--border)'}`,
              background: subTab === k ? 'linear-gradient(135deg, var(--accent), var(--accent-p))' : 'var(--bg-card)',
              color: subTab === k ? '#fff' : 'var(--txt-muted)',
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {/* 서브탭 콘텐츠 — key 리마운트로 전환 애니메이션(.tab-anim) 재생 */}
      <div key={subTab} className="tab-anim" style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      {subTab === 'dashboard' && (
        <>
          {/* 정보 호출(갱신) 시점 — 30초 폴링 기준 */}
          <div style={{ fontSize: 11, color: 'var(--txt-dim)', textAlign: 'right' }}>
            🕒 최근 호출: {lastUpdated ? lastUpdated.toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'medium' }) : '불러오는 중…'}
          </div>
          {/* 장 상태 */}
          <MarketSessionBar />
          {/* 시장 지수 — 섹터별 전환 */}
          <MarketIndices groups={indexGroups} />
          {/* 야간 예상가 — 국내 지수 아래, 전일 종가 × 야간 미국 지수선물 변동률 */}
          <NightEstimate />
          {/* 시장 심리: CNN 스타일 F&G 게이지(타임라인 포함) + 구성요소 + VIX + 암호화폐 */}
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'stretch' }}>
            <div style={{ flex: '1.5 1 460px', minWidth: 340, display: 'flex', flexDirection: 'column' }}>
              <CnnFearGreedGauge />
            </div>
            <FGComponents data={sentiment} />
            <VixGauge groups={indexGroups} theme={theme} />
            <CryptoSentimentCard data={cryptoSent} theme={theme} />
          </div>
          {/* 자산 규모 흐름 — 시장 심리 아래 */}
          <AssetTrendChart theme={theme} />
        </>
      )}

      {subTab === 'assets' && (
      <>
      {/* Error banners */}
      {anyError && (
        <div style={{
          padding: '10px 14px',
          background: 'rgba(239,68,68,0.08)',
          border: '1px solid rgba(239,68,68,0.2)',
          borderRadius: 8,
          fontSize: 12,
          color: 'var(--error)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
        }}>
          <span>{errorBalance ?? errorHoldings}</span>
          <button
            onClick={() => { setErrorBalance(null); setErrorHoldings(null) }}
            style={{ background: 'none', border: 'none', color: 'var(--error)', cursor: 'pointer', fontSize: 14 }}
            aria-label="오류 닫기"
          >
            ✕
          </button>
        </div>
      )}

      {/* Summary cards */}
      <section aria-label="포트폴리오 요약">
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <SummaryCard
            label="총매입금액"
            value={loadingBalance
              ? '…'
              : fmtKRW(balance.purchase_amount ?? totalBuyAmount)}
            hint="보유 종목 매입가 × 수량의 합 (원화 환산, 미국주는 매입환율 적용)"
            order={ordOf('buy')} onMove={(d) => moveCard('buy', d)}
          />
          <SummaryCard
            label="총평가금액"
            value={loadingBalance ? '…' : fmtKRW(balance.eval_amount)}
            hint="보유 종목 현재가 × 수량의 합 (원화 환산, 미국주는 현재환율 적용)"
            order={ordOf('eval')} onMove={(d) => moveCard('eval', d)}
          />
          <SummaryCard
            label="총평가손익 (원화/달러)"
            value={loadingBalance ? '…' : `${balance.eval_pnl >= 0 ? '+' : ''}${fmtKRW(balance.eval_pnl)}`}
            valueColor={pnlColor(balance.eval_pnl)}
            sub={loadingBalance || !balance.usd_krw
              ? undefined
              : `${balance.eval_pnl >= 0 ? '+' : '−'}$${Math.abs(balance.eval_pnl / balance.usd_krw).toLocaleString('en-US', { maximumFractionDigits: 2 })}`}
            hint="총평가금액 − 총매입금액 (보유 종목 평가손익 합, 환차손익 포함)"
            order={ordOf('pnl')} onMove={(d) => moveCard('pnl', d)}
          />
          <SummaryCard
            label="수익률"
            value={loadingBalance ? '…' : fmtPct(balance.pnl_rate)}
            valueColor={pnlColor(balance.pnl_rate)}
            sub={lastUpdated
              ? `최근 갱신 ${lastUpdated.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
              : undefined}
            hint="총평가손익 ÷ 총매입금액 × 100"
            order={ordOf('rate')} onMove={(d) => moveCard('rate', d)}
          />
          {/* 예수금 (원화/달러 구분 수동 입력) */}
          <div style={{ flex: '1 1 200px', minWidth: 180, order: ordOf('cash'), background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span style={{ flex: 1, fontSize: 11, color: 'var(--txt-muted)', fontWeight: 500, letterSpacing: '0.4px', textTransform: 'uppercase' }}>예수금 (원화 / 달러)</span>
            </span>
            {editingCash ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <span style={{ fontSize: 12, color: 'var(--txt-muted)', width: 14, flexShrink: 0, textAlign: 'center' }}>₩</span>
                  <input autoFocus value={cashKrwInput} inputMode="numeric"
                    onChange={(e) => setCashKrwInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') saveCash(); if (e.key === 'Escape') setEditingCash(false) }}
                    placeholder="원화"
                    style={{ flex: 1, minWidth: 0, padding: '4px 7px', fontSize: 13, background: 'var(--bg-surface)', color: 'var(--txt)', border: '1px solid var(--accent)', borderRadius: 5 }} />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <span style={{ fontSize: 12, color: 'var(--txt-muted)', width: 14, flexShrink: 0, textAlign: 'center' }}>$</span>
                  <input value={cashUsdInput} inputMode="decimal"
                    onChange={(e) => setCashUsdInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') saveCash(); if (e.key === 'Escape') setEditingCash(false) }}
                    placeholder="달러"
                    style={{ flex: 1, minWidth: 0, padding: '4px 7px', fontSize: 13, background: 'var(--bg-surface)', color: 'var(--txt)', border: '1px solid var(--accent)', borderRadius: 5 }} />
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                  <button onClick={() => setEditingCash(false)} style={{ ...ICON_BTN }}>취소</button>
                  <button onClick={saveCash} style={{ ...ICON_BTN, color: 'var(--success)' }}>저장</button>
                </div>
              </div>
            ) : (
              <span
                onClick={() => { setCashKrwInput(String(balance.cash_krw ?? 0)); setCashUsdInput(String(balance.cash_usd ?? 0)); setEditingCash(true) }}
                title="클릭하여 예수금 입력 (원화·달러)"
                style={{ cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 3 }}
              >
                {/* 합산 금액 (원화 환산) — 크게 */}
                <span style={{ fontSize: 20, fontWeight: 800, color: 'var(--txt)', fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.3px' }}>
                  {loadingBalance ? '…' : fmtKRW(balance.cash_deposit ?? 0)}
                </span>
                {/* 원화 / 달러 분해 — 작게 */}
                <span style={{ fontSize: 11, color: 'var(--txt-muted)', fontVariantNumeric: 'tabular-nums' }}>
                  ₩{(balance.cash_krw ?? 0).toLocaleString('ko-KR', { maximumFractionDigits: 0 })}
                  {' · '}
                  ${(balance.cash_usd ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  <span style={{ fontSize: 10, marginLeft: 4 }}>✏️</span>
                </span>
              </span>
            )}
            <span style={{ fontSize: 10.5, color: 'var(--txt-dim)', lineHeight: 1.4 }}>
              수동 입력한 현금 잔고 (원화 + 달러를 현재환율로 원화 환산해 합산). 클릭하여 수정.
            </span>
          </div>
          <SummaryCard
            strong
            label="총자산 (평가+예수금)"
            value={loadingBalance ? '…' : fmtKRW(balance.total_asset ?? balance.eval_amount)}
            valueColor="var(--accent)"
            hint="총평가금액 + 예수금 = 증권 기말자산. 자산 탭의 '주식 자산(현재)'으로 자동 연동됩니다."
            order={ordOf('total')} onMove={(d) => moveCard('total', d)}
          />
          <SummaryCard
            label="당일 손익"
            value={loadingHoldings ? '…' : !hasDayPnl ? '—' : `${dayPnl >= 0 ? '+' : ''}${fmtKRW(dayPnl)}`}
            valueColor={hasDayPnl ? pnlColor(dayPnl) : 'var(--txt-muted)'}
            sub={hasDayPnl ? '보유종목 당일 등락 합산' : '장중 시세 기준'}
            hint="보유 종목별 당일 등락(현재가 − 직전 종가) × 수량의 합 (원화 환산)"
            order={ordOf('daypnl')} onMove={(d) => moveCard('daypnl', d)}
          />
          <SummaryCard
            label="현금 비중"
            value={loadingBalance ? '…' : `${cashPct.toFixed(1)}%`}
            sub={`예수금 ${fmtKRW(balance.cash_deposit ?? 0)}`}
            hint="예수금 ÷ 총자산 × 100"
            order={ordOf('cashpct')} onMove={(d) => moveCard('cashpct', d)}
          />
          <SummaryCard
            label="보유 종목 수"
            value={loadingHoldings ? '…' : `${holdings.length}종목`}
            sub={`국내 ${holdings.filter((h) => h.market === 'KR').length} · 미국 ${holdings.filter((h) => h.market === 'US').length}`}
            hint="현재 보유 중인 국내·미국 종목 합계"
            order={ordOf('count')} onMove={(d) => moveCard('count', d)}
          />
        </div>
      </section>

      {/* Holdings table */}
      <section aria-label="보유 종목">
        <div style={{
          background: 'var(--bg-card)',
          border: '1px solid var(--border)',
          borderRadius: 12,
          overflow: 'hidden',
        }}>
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 16px',
            borderBottom: holdings.length > 0 ? '1px solid var(--border)' : 'none',
          }}>
            <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--txt)' }}>보유 종목</span>
            <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              {loadingHoldings && (
                <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>새로고침 중…</span>
              )}
              {errorHoldings && !loadingHoldings && (
                <span style={{ fontSize: 11, color: 'var(--error)' }}>{errorHoldings}</span>
              )}
              <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>8초마다 자동 갱신</span>
              <button
                onClick={() => setShowAddModal(true)}
                style={{ padding: '4px 10px', fontSize: 11, cursor: 'pointer', background: 'rgba(59,130,246,0.12)', color: '#60a5fa', border: '1px solid rgba(59,130,246,0.3)', borderRadius: 6 }}
              >
                ＋ 종목 추가
              </button>
              <button
                onClick={refreshAll}
                disabled={loadingHoldings}
                style={{ padding: '4px 10px', fontSize: 11, cursor: 'pointer', background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)', borderRadius: 6, opacity: loadingHoldings ? 0.5 : 1 }}
                aria-label="보유종목·잔고 강제 새로고침"
                title="시세 캐시를 비우고 보유종목·총평가금액·지수를 강제로 다시 받아옵니다"
              >
                새로고침
              </button>
            </span>
          </div>
          {mutError && (
            <div style={{ padding: '8px 16px', fontSize: 12, color: 'var(--error)', borderBottom: '1px solid var(--border)' }}>{mutError}</div>
          )}
          {/* 국장 / 미장 구분 */}
          {(['KR', 'US'] as const).map((mkt) => {
            const group = holdings.filter((h) => h.market === mkt)
            if (group.length === 0) return null
            // 시장별 평가손익 합계(원화 환산) + 수익률
            const grpPnl = group.reduce((s, h) => s + (h.eval_pnl_krw ?? 0), 0)
            const grpBuy = group.reduce((s, h) => s + (h.purchase_amount_krw ?? 0), 0)
            const grpRate = grpBuy ? (grpPnl / grpBuy) * 100 : 0
            return (
              <div key={mkt}>
                <div style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
                  padding: '8px 16px', fontSize: 12, fontWeight: 700,
                  color: mkt === 'US' ? '#60a5fa' : '#34d399',
                  background: mkt === 'US' ? 'rgba(59,130,246,0.06)' : 'rgba(16,185,129,0.05)',
                  borderBottom: '1px solid var(--border)',
                }}>
                  <span>{mkt === 'KR' ? '🇰🇷 국내장' : '🇺🇸 미국장'} · {group.length}종목</span>
                  <span style={{ fontVariantNumeric: 'tabular-nums', color: pnlColor(grpPnl) }}
                    title="해당 시장 보유종목 평가손익 합계(원화 환산)">
                    평가손익 {grpPnl >= 0 ? '+' : '−'}{fmtKRW(Math.abs(grpPnl))} ({grpRate >= 0 ? '+' : ''}{grpRate.toFixed(2)}%)
                  </span>
                </div>
                <HoldingsTable
                  holdings={group}
                  editId={editId}
                  editQty={editQty}
                  editAvg={editAvg}
                  editFx={editFx}
                  usdKrw={balance.usd_krw ?? 0}
                  totalKrw={totalHoldingKrw}
                  onEditQty={setEditQty}
                  onEditAvg={setEditAvg}
                  onEditFx={setEditFx}
                  onStartEdit={startEdit}
                  onCancelEdit={() => setEditId(null)}
                  onSaveEdit={saveEdit}
                  onDelete={removeHolding}
                />
              </div>
            )
          })}
          {holdings.length === 0 && (
            <div style={{ padding: '24px 0', color: 'var(--txt-muted)', fontSize: 13, textAlign: 'center' }}>
              보유 종목이 없습니다. "＋ 종목 추가"로 등록하세요.
            </div>
          )}
        </div>
      </section>

      {/* 보유 종목 관련 메모리칩 노트 */}
      <RelatedStudyNotes tickers={holdings.map((h) => String(h.symbol ?? '').split('.')[0]).filter(Boolean)} />

      {/* Portfolio charts */}
      <PortfolioCharts holdings={holdings} theme={theme} cash={balance.cash_deposit ?? 0} usdKrw={balance.usd_krw ?? 0} />
      </>
      )}

      {subTab === 'watchlist' && <WatchlistView theme={theme} />}
      {subTab === 'market' && <MarketPulse />}

      {subTab === 'data' && <DataView theme={theme} />}
      </div>
    </div>
  )
}

// ── 설명 툴팁 (ⓘ 아이콘 hover) — 지수·심리 산출방식 안내 ──────────────────────
// position:fixed + body 포털로 컨테이너 overflow/클리핑 회피. 라이트/다크 CSS 변수.
function InfoTip({ text, label }: { text?: string; label?: string }) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const ref = useRef<HTMLSpanElement>(null)
  if (!text) return null
  const show = () => {
    const r = ref.current?.getBoundingClientRect()
    if (r) setPos({ top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 268)) })
    setOpen(true)
  }
  return (
    <span
      ref={ref}
      onMouseEnter={show}
      onMouseLeave={() => setOpen(false)}
      onClick={(e) => { e.stopPropagation(); show() }}
      aria-label="설명"
      style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: 14, height: 14, marginLeft: 5, borderRadius: '50%', cursor: 'help',
        border: '1px solid var(--border)', color: 'var(--txt-dim)', fontSize: 9, fontWeight: 700,
        fontStyle: 'normal', lineHeight: 1, verticalAlign: 'middle', flexShrink: 0, userSelect: 'none',
      }}
    >
      i
      {open && pos && createPortal(
        <div style={{
          position: 'fixed', top: pos.top, left: pos.left, zIndex: 1200, width: 260,
          background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 8,
          padding: '9px 11px', fontSize: 11.5, lineHeight: 1.55,
          boxShadow: '0 10px 32px rgba(0,0,0,0.35)', pointerEvents: 'none',
        }}>
          {label && <div style={{ fontWeight: 700, marginBottom: 4, color: 'var(--txt)' }}>{label}</div>}
          <div style={{ color: 'var(--txt-muted)' }}>{text}</div>
        </div>, document.body)}
    </span>
  )
}

// ── 야간 예상가 (전일 종가 × 야간 미국 지수선물 변동률) ─────────────────────────
const NIGHT_NOTE =
  'yfinance엔 코스피200 야간선물·개별종목 야간 시세가 없어, 24시간 거래되는 미국 ' +
  '지수선물(NQ·ES) 변동률을 전일 종가에 반영한 추정치입니다. 실거래가가 아닙니다.'

function NightTile({ t }: { t: NightEstimateTile }) {
  const { theme } = useContext(ThemeContext)
  const pct = t.expected_pct
  const up = (pct ?? 0) >= 0
  const down = theme === 'light' ? '#2563eb' : '#60a5fa'
  const upC = theme === 'light' ? '#dc2626' : '#f87171'
  const col = (t.error || pct == null) ? 'var(--txt-muted)' : up ? upC : down
  const fmt = (n: number | null | undefined) =>
    n == null ? '—' : n.toLocaleString(undefined, { maximumFractionDigits: 2 })
  const method = (t.expected_price != null && t.prev_close != null && t.futures_pct != null)
    ? `예상가 = 전일 종가 ${fmt(t.prev_close)} × (1 + ${t.futures_basis} ${t.futures_pct >= 0 ? '+' : ''}${t.futures_pct}%) = ${fmt(t.expected_price)}. ${NIGHT_NOTE}`
    : NIGHT_NOTE
  const h = useHoverChart(t.code)
  return (
    <div
      ref={h.ref}
      onMouseEnter={h.onMouseEnter}
      onMouseLeave={h.onMouseLeave}
      style={{
        flex: '1 1 150px', minWidth: 140, padding: '10px 14px', cursor: 'help',
        background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 10,
      }}
    >
      <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginBottom: 4 }}>{t.name}</div>
      <div style={{ fontSize: 17, fontWeight: 700, color: 'var(--txt)', fontVariantNumeric: 'tabular-nums' }}>
        {t.error || t.expected_price == null ? '—' : fmt(t.expected_price)}
      </div>
      <div style={{ fontSize: 12, fontWeight: 600, color: col, fontVariantNumeric: 'tabular-nums', marginTop: 2 }}>
        {t.error ? '조회 실패' : pct == null ? '—' : `${up ? '▲' : '▼'} ${Math.abs(pct).toFixed(2)}% · 종가 ${fmt(t.prev_close)}`}
      </div>
      {h.open && h.pos && (
        <ChartPopup
          pos={h.pos} name={`${t.name} (최근 시세)`}
          sub={pct == null ? undefined : `예상 ${up ? '▲' : '▼'} ${Math.abs(pct).toFixed(2)}%`}
          subColor={col} upColor={upC} downColor={down} pts={h.pts} info={method}
        />
      )}
    </div>
  )
}

function NightEstimate() {
  const [tiles, setTiles] = useState<NightEstimateTile[]>([])
  const [futures, setFutures] = useState<MarketIndex[]>([])
  useEffect(() => {
    let alive = true
    const load = () => {
      if (!document.hidden) api.getNightEstimate().then((d) => {
        if (alive) { setTiles(d.tiles); setFutures(d.futures ?? []) }
      }).catch(() => {})
    }
    load()
    const id = setInterval(load, 60_000)
    const onVis = () => { if (!document.hidden) load() }
    document.addEventListener('visibilitychange', onVis)
    return () => { alive = false; clearInterval(id); document.removeEventListener('visibilitychange', onVis) }
  }, [])
  if (tiles.length === 0 && futures.length === 0) return null
  return (
    <section aria-label="야간 예상가" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {/* 야간 글로벌 선물 — 24시간 거래되는 실제 선물 시세 (예상가의 근거) */}
      {futures.length > 0 && (
        <>
          <div style={{ display: 'flex', alignItems: 'center', fontSize: 12, fontWeight: 700, color: 'var(--txt-muted)' }}>
            🌐 야간 글로벌 선물
            <InfoTip label="야간 글로벌 선물" text="미국 지수선물(나스닥100·S&P500·다우)은 정규장 외에도 거의 24시간 거래되어, 한국 정규장 마감 후~개장 전 '야간' 시장 방향을 보여줍니다. 아래 야간 예상가의 변동률 근거입니다." />
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            {futures.map((ix) => <IndexCard key={ix.symbol} ix={ix} />)}
          </div>
        </>
      )}
      {/* 야간 예상가 — 위 선물 변동률을 전일 종가에 반영한 추정 */}
      {tiles.length > 0 && (
        <>
          <div style={{ display: 'flex', alignItems: 'center', fontSize: 12, fontWeight: 700, color: 'var(--txt-muted)', marginTop: 2 }}>
            🌙 야간 예상가
            <InfoTip label="야간 예상가 산출 방식" text={`전일(최근) 종가 × (1 + 야간 미국 지수선물 변동률)로 추정합니다. 반도체(삼성전자·SK하이닉스)는 나스닥100 선물(NQ), 현대차는 S&P500 선물(ES), 코스피는 두 선물 평균을 적용합니다. ${NIGHT_NOTE}`} />
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            {tiles.map((t) => <NightTile key={t.code} t={t} />)}
          </div>
        </>
      )}
    </section>
  )
}

// ── 지표 산출방식 툴팁 (워크플로 생성 + 적대적 정확성 검증본) ────────────────
// 지수=yfinance 심볼, F&G 구성요소=백엔드 한국어 라벨, 기타=고정 키.
const INDICATOR_TOOLTIPS: Record<string, string> = {
  // 국내
  '^KS11': '유가증권시장(KOSPI) 상장 종목 전체의 시가총액을 기준 시점과 비교해 나타낸 종합주가지수입니다. yfinance에서 ^KS11 심볼의 시세 데이터를 받아 표시합니다.',
  '^KQ11': '코스닥시장 상장 종목 전체의 시가총액을 기준 시점과 비교해 나타낸 종합주가지수입니다. yfinance에서 ^KQ11 심볼의 시세 데이터를 받아 표시합니다.',
  'USDKRW=X': '미국 1달러를 사는 데 필요한 원화 금액을 나타내는 환율로, 값이 오르면 같은 1달러를 더 많은 원으로 바꿔야 하므로 원화 약세를 의미합니다. yfinance에서 USDKRW=X 심볼의 시세 데이터를 받아 표시합니다.',
  // 미국
  '^IXIC': '미국 나스닥 거래소에 상장된 거의 모든 보통주·ADR·REIT를 유동주식조정 시가총액 가중 방식으로 산출한 지수로, 기술주 비중이 높습니다. yfinance(야후 파이낸스)를 통해 시세를 가져오며, 무료 데이터 특성상 약 15분 지연될 수 있고 본 앱은 최대 10분간 캐시합니다.',
  '^GSPC': '미국 대형주를 대표하는 500여 개 종목을 유동주식조정 시가총액 가중 방식으로 산출한 지수로, S&P 위원회가 시가총액·유동성·수익성 등 기준에 따라 선정하며 미국 증시 전반을 대표합니다. yfinance를 통해 시세를 가져오며, 무료 데이터 특성상 약 15분 지연될 수 있고 본 앱은 최대 10분간 캐시합니다.',
  '^DJI': '미국 대표 우량주 30개 종목을 주가 가중 방식으로 산출한 지수입니다. yfinance를 통해 시세를 가져오며, 무료 데이터 특성상 약 15분 지연될 수 있고 본 앱은 최대 10분간 캐시합니다.',
  'NQ=F': '나스닥100 지수를 기초자산으로 하는 CME E-mini 선물로, 일요일 저녁부터 금요일 오후까지 매일 1시간 정산 휴장을 제외하고 거의 24시간 거래되어 정규장 외 시간의 시장 방향성을 가늠하는 데 활용됩니다. yfinance를 통해 시세를 가져오며, 지연될 수 있고 본 앱은 최대 10분간 캐시합니다.',
  'ES=F': 'S&P500 지수를 기초자산으로 하는 CME E-mini 선물로, 일요일 저녁부터 금요일 오후까지 매일 1시간 정산 휴장을 제외하고 거의 24시간 거래되어 정규장 외 시간의 시장 방향성을 가늠하는 데 활용됩니다. yfinance를 통해 시세를 가져오며, 지연될 수 있고 본 앱은 최대 10분간 캐시합니다.',
  'YM=F': '다우존스 산업평균지수를 기초자산으로 하는 CBOT E-mini 선물로, 일요일 저녁부터 금요일 오후까지 매일 1시간 정산 휴장을 제외하고 거의 24시간 거래되어 정규장 외 시간의 시장 방향성을 가늠하는 데 활용됩니다. yfinance를 통해 시세를 가져오며, 지연될 수 있고 본 앱은 최대 10분간 캐시합니다.',
  '^SOX': '미국에 상장된 주요 반도체 기업(설계·제조·유통·판매)을 수정 시가총액 가중 방식으로 산출한 30종목 지수로, 반도체 업황을 대표합니다. yfinance를 통해 시세를 가져오며, 무료 데이터 특성상 약 15분 지연될 수 있고 본 앱은 최대 10분간 캐시합니다.',
  '^VIX': 'S&P 500 옵션 가격에 내재된 향후 30일 기대 변동성을 나타내는 CBOE 지수로, 수치가 높을수록 시장의 공포·불안 심리가 크다는 의미입니다. yfinance를 통해 시세를 가져오며, 지연될 수 있고 본 앱은 최대 10분간 캐시합니다.',
  // 글로벌
  '^N225': '일본 도쿄증권거래소 상장 대표 종목 225개로 구성된 주가평균식(가격가중) 지수입니다. yfinance를 통해 시세를 받아오며, 일본 대형주 중심의 증시 흐름을 나타냅니다.',
  '^HSI': '홍콩증권거래소 상장 주요 대형주로 구성된 유동주식(free-float) 시가총액 가중 지수입니다. yfinance를 통해 시세를 받아오며, 홍콩 및 중국 본토 연계 기업의 증시 흐름을 나타냅니다.',
  '^BSESN': '인도 봄베이증권거래소(BSE) 대표 종목 30개로 구성된 유동주식(free-float) 시가총액 가중 지수입니다. yfinance를 통해 시세를 받아오며, 인도 대형주 중심의 증시 흐름을 나타냅니다.',
  '^GDAXI': '독일 프랑크푸르트증권거래소 대표 우량주 40개로 구성된 유동주식(free-float) 시가총액 가중 지수입니다. yfinance를 통해 시세를 받아오며, 독일 대형주 중심의 증시 흐름을 나타냅니다.',
  '^FTSE': '런던증권거래소 상장 시가총액 상위 100개 기업으로 구성된 유동주식(free-float) 시가총액 가중 지수입니다. yfinance를 통해 시세를 받아오며, 영국 대형주 중심의 증시 흐름을 나타냅니다.',
  '^STOXX50E': '유로존 주요국 대표 우량주 50개로 구성된 유동주식(free-float) 시가총액 가중 지수입니다. yfinance를 통해 시세를 받아오며, 유로존 대형주 전반의 증시 흐름을 나타냅니다.',
  // 금리/채권
  '^TNX': '미국 재무부가 발행한 만기 10년 국채의 시장 수익률(연 %)로, 장기 금리와 경기·물가 기대를 가늠하는 핵심 지표입니다. yfinance를 통해 CBOE가 산출하는 10년물 국채 수익률 지수(^TNX) 값을 가져옵니다.',
  '^IRX': '미국 재무부가 발행한 만기 13주(약 3개월) 단기 국채(T-Bill)의 할인율 기준 금리(연 %)로, 단기 자금시장 금리와 통화정책 기조를 반영합니다. yfinance를 통해 CBOE가 산출하는 13주 국채 금리 지수(^IRX) 값을 가져옵니다.',
  '114260.KS': '한국 국고채 3년 만기 채권에 투자하는 ETF의 한국거래소 상장 가격으로, 국고채 가격지수(MKF 국고채 지수)를 추종합니다. 채권 가격은 금리와 반대로 움직이므로(금리 하락 시 가격 상승), 이 ETF 가격은 국내 단·중기 채권금리 흐름을 역방향으로 반영합니다. yfinance를 통해 시세를 가져옵니다.',
  '148070.KS': '한국 국고채 10년 만기 채권에 투자하는 ETF의 한국거래소 상장 가격으로, 국고채 10년 가격지수(KIS 10년 국고채 지수)를 추종합니다. 채권 가격은 금리와 반대로 움직이므로(금리 하락 시 가격 상승), 이 ETF 가격은 국내 장기 채권금리 흐름을 역방향으로 반영합니다. yfinance를 통해 시세를 가져옵니다.',
  // 원자재/암호화폐
  'GC=F': '미국 COMEX에 상장된 금 선물 가격을 측정합니다. yfinance를 통해 시세를 집계하며, 미국 달러(트로이온스당) 기준으로 표시됩니다.',
  'SI=F': 'COMEX 은 선물의 가격을 측정합니다. yfinance를 통해 시세를 집계하며, 미국 달러(트로이온스당) 기준으로 표시됩니다.',
  'HG=F': 'COMEX 구리 선물의 가격을 측정합니다. yfinance를 통해 시세를 집계하며, 미국 달러(파운드당) 기준으로 표시됩니다.',
  'CL=F': '미국 서부텍사스산원유(WTI)의 NYMEX 선물 가격을 측정합니다. yfinance를 통해 시세를 집계하며, 미국 달러(배럴당) 기준으로 표시됩니다.',
  'LIT': '리튬 채굴·가공 및 배터리 기술 관련 글로벌 기업에 투자하는 Global X Lithium & Battery Tech ETF로, Solactive Global Lithium 지수를 추종합니다. yfinance를 통해 시세를 집계하며, 리튬·배터리 산업 동향의 참고 지표로 활용됩니다.',
  'BTC-USD': '비트코인의 미국 달러 환산 가격을 측정합니다. yfinance를 통해 BTC-USD 시세를 집계합니다.',
  'ETH-USD': '이더리움의 미국 달러 환산 가격을 측정합니다. yfinance를 통해 ETH-USD 시세를 집계합니다.',
  // 시장 심리 (고정 키)
  'fg_overall': '미국 증시 투자심리를 0(극공포)에서 100(극탐욕)으로 나타내는 종합지표입니다. CNN이 시장 모멘텀, 주가 강도, 풋/콜 비율 등 7개 구성요소를 종합해 산출하며, 본 대시보드는 해당 값을 가져와 표시합니다.',
  'vix_gauge': 'S&P500 옵션 가격에 내재된 향후 30일 기대 변동성을 나타내는 변동성지수(^VIX)를 활용해 시장의 공포 수준을 구간별로 표시합니다. 구간 기준(15 미만 안정, 15~20 보통, 20~30 경계, 30 초과 공포)은 본 대시보드 자체 표시용 분류이며 공식 표준이 아닙니다.',
  'crypto_fg': '암호화폐(비트코인 중심) 시장의 투자심리를 0(극공포)에서 100(극탐욕)으로 나타냅니다. alternative.me가 변동성(25%), 시장 모멘텀·거래량(25%), 소셜미디어(15%), 비트코인 도미넌스(10%), 검색 트렌드(10%)를 종합해 산출한 값을 표시합니다(서베이 15% 항목은 현재 중단).',
  'asset_trend': '일별 총자산(보유 평가금액 + 예수금)의 스냅샷을 선으로 이은 추이입니다. 매일 00:00 이후 첫 접속/스케줄러 틱에 당일 자산을 1회 기록해 누적하며, 기간은 우상단에서 조정할 수 있습니다.',
  // F&G 7개 구성요소 (백엔드 한국어 라벨 기준)
  '시장 모멘텀': 'S&P500 지수가 추세상 어느 위치에 있는지로 투자심리를 측정합니다. S&P500 현재가가 125일 이동평균선보다 높으면 탐욕, 낮으면 공포로 해석됩니다.',
  '주가 강도': '시장 전반의 상승 동력이 얼마나 강한지를 측정합니다. 뉴욕증권거래소(NYSE)에서 52주 신고가를 기록한 종목 수와 신저가 종목 수를 비교해 산출합니다.',
  '주가 폭': '상승·하락 거래량의 분포로 시장 참여의 폭을 측정합니다. 상승 종목과 하락 종목의 거래량을 누적 집계하는 McClellan Volume Summation 지표를 기반으로 산출합니다.',
  '풋/콜 옵션': '옵션 시장에서 하락 베팅(풋)과 상승 베팅(콜)의 비중으로 투자심리를 측정합니다. 풋 거래량을 콜 거래량으로 나눈 비율의 5일 평균으로 산출하며, 값이 높을수록 공포 심리가 강합니다.',
  '변동성(VIX)': '시장의 변동성 수준으로 투자자의 불안 심리를 측정합니다. VIX 지수의 현재 값을 50일 이동평균과 비교해 산출하며, 변동성이 평균보다 높으면 공포로 해석됩니다.',
  '정크본드 수요': '위험자산에 대한 투자자의 선호도를 채권 시장으로 측정합니다. 정크본드(고수익 채권)와 투자등급 채권 간 수익률 스프레드로 산출하며, 스프레드가 좁을수록 위험 선호(탐욕)를 뜻합니다.',
  '안전자산 수요': '투자자가 주식과 국채 중 어디로 자금을 옮기는지로 위험 회피 심리를 측정합니다. 최근 20거래일간 주식 수익률과 국채 수익률의 차이로 산출하며, 국채 수익률이 주식을 앞설수록 공포로 해석됩니다.',
}

// ── 간이 라인 차트 (마우스오버 스파크라인) ───────────────────────────────────
// 종가 시계열을 가벼운 SVG로. 심볼별 10분 모듈 캐시로 hover 재요청 스팸 방지.
const _histCache = new Map<string, { ts: number; data: [number, number][] }>()

function MiniSparkline({ pts, upColor, downColor }: {
  pts: [number, number][] | null; upColor: string; downColor: string
}) {
  const box: CSSProperties = { height: 84, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, color: 'var(--txt-muted)' }
  if (pts === null) return <div style={box}>불러오는 중…</div>
  if (pts.length < 2) return <div style={box}>차트 데이터 없음</div>
  const W = 248, H = 84, pad = 6
  const ys = pts.map((p) => p[1])
  const min = Math.min(...ys), max = Math.max(...ys)
  const span = (max - min) || 1
  const xstep = (W - 2 * pad) / (pts.length - 1)
  const yOf = (v: number) => pad + (H - 2 * pad) * (1 - (v - min) / span)
  const line = pts.map((p, i) => `${i ? 'L' : 'M'} ${(pad + i * xstep).toFixed(1)} ${yOf(p[1]).toFixed(1)}`).join(' ')
  const area = `${line} L ${(pad + (pts.length - 1) * xstep).toFixed(1)} ${H - pad} L ${pad.toFixed(1)} ${H - pad} Z`
  const color = pts[pts.length - 1][1] >= pts[0][1] ? upColor : downColor  // 기간 추이 방향(한국식 상승빨강)
  const fmt = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: 2 })
  return (
    <div>
      <svg width={W} height={H} style={{ display: 'block' }}>
        <path d={area} fill={color} opacity={0.12} />
        <path d={line} fill="none" stroke={color} strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" />
      </svg>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, color: 'var(--txt-dim)', marginTop: 2 }}>
        <span>저 {fmt(min)}</span><span>고 {fmt(max)}</span>
      </div>
    </div>
  )
}

function useHoverChart(symbol?: string) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const [pts, setPts] = useState<[number, number][] | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const onMouseEnter = () => {
    if (!symbol) return
    const r = ref.current?.getBoundingClientRect()
    if (r) setPos({ top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 284)) })
    setOpen(true)
    const c = _histCache.get(symbol)
    if (c && Date.now() - c.ts < 600_000) { setPts(c.data); return }
    setPts(null)
    api.getHistory(symbol).then((d) => {
      const p = (d.points || []) as [number, number][]
      _histCache.set(symbol, { ts: Date.now(), data: p })
      setPts(p)
    }).catch(() => setPts([]))
  }
  const onMouseLeave = () => setOpen(false)
  return { ref, onMouseEnter, onMouseLeave, open, pos, pts }
}

function ChartPopup({ pos, name, sub, subColor, upColor, downColor, pts, info }: {
  pos: { top: number; left: number }; name: string; sub?: string; subColor?: string
  upColor: string; downColor: string; pts: [number, number][] | null; info?: string
}) {
  return createPortal(
    <div style={{
      position: 'fixed', top: pos.top, left: pos.left, zIndex: 1200, width: 272,
      background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 10,
      padding: '10px 12px', boxShadow: '0 12px 36px rgba(0,0,0,0.4)', pointerEvents: 'none',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6, gap: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--txt)' }}>{name}</span>
        {sub && <span style={{ fontSize: 11, fontWeight: 600, color: subColor ?? 'var(--txt-muted)', fontVariantNumeric: 'tabular-nums' }}>{sub}</span>}
      </div>
      <MiniSparkline pts={pts} upColor={upColor} downColor={downColor} />
      <div style={{ fontSize: 9.5, color: 'var(--txt-dim)', marginTop: 4 }}>최근 1개월 · yfinance 종가</div>
      {info && <div style={{ fontSize: 11, lineHeight: 1.5, color: 'var(--txt-muted)', marginTop: 8 }}>{info}</div>}
    </div>, document.body,
  )
}

// 한국식 상승빨강/하락파랑 (테마별)
function trendColors(theme: 'dark' | 'light') {
  return theme === 'light'
    ? { up: '#dc2626', down: '#2563eb' }
    : { up: '#f87171', down: '#60a5fa' }
}

// ── 관심종목 탭 — 섹터별 표 비교 + 검색 프리뷰 + 분할뷰(드래그앤드롭) ──────────────
type WlSort = { col: string; dir: 'asc' | 'desc' }
type WlZone = 'center' | 'left' | 'right' | 'top' | 'bottom'
type WlNode = { t: 'leaf'; sector: string } | { t: 'split'; dir: 'h' | 'v'; a: WlNode; b: WlNode }
const WL_LAYOUT_KEY = 'maestro_wl_layout'
const WL_SORT_KEY = 'maestro_wl_sort'
const WL_FAVS_KEY = 'maestro_wl_favs'        // 섹터 즐겨찾기(최대 4, 순서 의미 있음)
const WL_SECORDER_KEY = 'maestro_wl_secorder' // 사이드바 섹터 표시 순서

// 전문가들이 쓰는 표준 섹터 — 검색/추가 시 datalist로 선택, 직접 입력도 가능.
const SECTOR_PRESETS = [
  '반도체', '반도체장비', '2차전지', '디스플레이', '자동차', '조선', '방산', '우주항공',
  '인터넷/플랫폼', '게임', '엔터/미디어', '바이오/제약', '헬스케어', '금융', '증권/보험',
  '에너지/화학', '정유', '철강/소재', '건설/부동산', '유통/소비재', '식음료', '통신',
  '전력/유틸리티', '원자력', '로봇', 'AI', '메타버스', '여행/항공', 'ETF/지수', '암호화폐', '기타',
]

// 표시 컬럼 — 국장/미장은 '장' 컬럼에만(기업명 셀 배지 제거: 중복 정리). 모두 nowrap(세로글자 방지).
const WL_COLS: { key: string; label: string; w?: number; align?: 'left' | 'right' | 'center' }[] = [
  { key: 'label', label: '기업명' },
  { key: 'ticker', label: '티커', w: 80, align: 'left' },
  { key: 'symbol', label: '종목코드', w: 92, align: 'left' },
  { key: 'market', label: '장', w: 52, align: 'center' },
  { key: 'market_label', label: '장상태', w: 70, align: 'center' },
  { key: 'price', label: '현재가', w: 112, align: 'right' },
  { key: 'change_pct', label: '등락(액·%)', w: 104, align: 'right' },
]

function wlSortVal(w: TickerWatch, col: string): number | string {
  switch (col) {
    case 'price': return w.price ?? -Infinity
    case 'change_pct': return w.change_pct ?? -Infinity
    case 'market': return w.market ?? ''
    case 'market_label': return w.market_label ?? ''
    case 'ticker': return (w.ticker ?? w.symbol ?? '')
    case 'symbol': return w.symbol ?? ''
    default: return (w.label ?? '').toLowerCase()
  }
}

// ── 분할 트리(이진) 헬퍼 ──────────────────────────────────────────────────────
function wlLeaves(n: WlNode | null): string[] {
  if (!n) return []
  return n.t === 'leaf' ? [n.sector] : [...wlLeaves(n.a), ...wlLeaves(n.b)]
}
function wlRemove(n: WlNode | null, sector: string): WlNode | null {
  if (!n) return null
  if (n.t === 'leaf') return n.sector === sector ? null : n
  const a = wlRemove(n.a, sector), b = wlRemove(n.b, sector)
  if (!a) return b
  if (!b) return a
  return { ...n, a, b }
}
function wlApply(n: WlNode, target: string, dragged: string, zone: WlZone): WlNode {
  if (n.t === 'leaf') {
    if (n.sector !== target) return n
    if (zone === 'center') return { t: 'leaf', sector: dragged }
    const dir = (zone === 'left' || zone === 'right') ? 'h' : 'v'
    const dl: WlNode = { t: 'leaf', sector: dragged }
    const draggedFirst = zone === 'left' || zone === 'top'
    return { t: 'split', dir, a: draggedFirst ? dl : n, b: draggedFirst ? n : dl }
  }
  return { ...n, a: wlApply(n.a, target, dragged, zone), b: wlApply(n.b, target, dragged, zone) }
}
// 기본 균형 레이아웃 — 1:단일 2:좌우 3:위1·아래2 4:2x2
function wlBalanced(secs: string[]): WlNode | null {
  const L = (s: string): WlNode => ({ t: 'leaf', sector: s })
  const H = (a: WlNode, b: WlNode): WlNode => ({ t: 'split', dir: 'h', a, b })
  const V = (a: WlNode, b: WlNode): WlNode => ({ t: 'split', dir: 'v', a, b })
  const s = secs.slice(0, 4)
  if (s.length === 0) return null
  if (s.length === 1) return L(s[0])
  if (s.length === 2) return H(L(s[0]), L(s[1]))
  if (s.length === 3) return V(L(s[0]), H(L(s[1]), L(s[2])))
  return V(H(L(s[0]), L(s[1])), H(L(s[2]), L(s[3])))
}

// 절대 등락액 포맷 — KR: 원(정수), US: $(2자리)
function fmtChgAmt(n: number, market: 'KR' | 'US'): string {
  const a = Math.abs(n)
  return market === 'US' ? `$${a.toFixed(2)}` : Math.round(a).toLocaleString('ko-KR')
}

function WatchTableRow({ w, tc, onRemove }: { w: TickerWatch; tc: { up: string; down: string }; onRemove: (id: number) => void }) {
  const up = (w.change_pct ?? 0) >= 0
  const col = w.error ? 'var(--txt-muted)' : up ? tc.up : tc.down
  const mkt = (w.market === 'KR' ? 'KR' : 'US') as 'KR' | 'US'
  const h = useHoverChart(w.symbol)
  const td: CSSProperties = { padding: '8px 10px', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', fontSize: 13 }
  return (
    <tr draggable onDragStart={(e) => { e.dataTransfer.setData('text/plain', `row:${w.id}`); h.onMouseLeave() }}
      onMouseEnter={h.onMouseEnter} onMouseLeave={h.onMouseLeave}
      style={{ borderTop: '1px solid var(--border)', cursor: 'grab' }}>
      <td style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>
        <span ref={h.ref} style={{ fontWeight: 700, color: 'var(--txt)', cursor: 'help', fontSize: 14 }}>{w.label || w.ticker || w.symbol}</span>
      </td>
      <td style={{ ...td, color: 'var(--txt-muted)' }}>{w.ticker ?? w.symbol}</td>
      <td style={{ ...td, color: 'var(--txt-dim)' }}>{w.symbol}</td>
      <td style={{ ...td, textAlign: 'center' }}>
        <MarketBadge market={mkt} />
      </td>
      <td style={{ ...td, textAlign: 'center' }}><MarketStateText label={w.market_label} /></td>
      <td style={{ ...td, textAlign: 'right', fontWeight: 800, color: 'var(--txt)', fontSize: 14 }}>{w.error || w.price == null ? '—' : fmtPrice(w.price, mkt)}</td>
      <td style={{ ...td, textAlign: 'right', fontWeight: 800, color: col }}>
        {w.error ? '실패' : w.price == null ? (
          // 시세 미도착 — '▲ 0.00%' 가짜 값 대신 빈 표시 (데이터 도착 후 실제 등락 표시)
          <span style={{ color: 'var(--txt-dim)' }}>—</span>
        ) : (
          <>
            <div style={{ fontSize: 13.5 }}>{up ? '▲' : '▼'} {(w.change_pct ?? 0).toFixed(2)}%</div>
            <div style={{ fontSize: 11.5, fontWeight: 700, opacity: 0.92 }}>{(w.change ?? 0) >= 0 ? '+' : '−'}{fmtChgAmt(w.change ?? 0, mkt)}</div>
          </>
        )}
      </td>
      <td style={{ padding: '8px 6px', textAlign: 'center' }}>
        <button onClick={() => onRemove(w.id)} title="삭제" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--txt-dim)', fontSize: 13 }}>✕</button>
      </td>
      {h.open && h.pos && <ChartPopup pos={h.pos} name={w.label || w.symbol} sub={w.error ? undefined : `${up ? '▲' : '▼'} ${(w.change_pct ?? 0).toFixed(2)}%`} subColor={col} upColor={tc.up} downColor={tc.down} pts={h.pts} />}
    </tr>
  )
}

function SectorTable({ rows, sort, onSort, onRemove, tc }: {
  rows: TickerWatch[]; sort: WlSort; onSort: (col: string) => void
  onRemove: (id: number) => void; tc: { up: string; down: string }
}) {
  const sorted = useMemo(() => {
    const arr = [...rows]
    const { col, dir } = sort
    arr.sort((a, b) => {
      const va = wlSortVal(a, col), vb = wlSortVal(b, col)
      const r = va < vb ? -1 : va > vb ? 1 : 0
      return dir === 'asc' ? r : -r
    })
    return arr
  }, [rows, sort])
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, tableLayout: 'auto' }}>
      <thead>
        <tr>
          {WL_COLS.map((c) => (
            <th key={c.key} onClick={() => onSort(c.key)}
              style={{ padding: '8px 10px', textAlign: c.align ?? 'left', width: c.w, cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap', fontSize: 12, fontWeight: 700, color: sort.col === c.key ? 'var(--accent-p)' : 'var(--txt-muted)', borderBottom: '1px solid var(--border)' }}>
              {c.label}{sort.col === c.key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
            </th>
          ))}
          <th style={{ width: 30, borderBottom: '1px solid var(--border)' }} />
        </tr>
      </thead>
      <tbody>
        {sorted.map((w) => <WatchTableRow key={w.id} w={w} tc={tc} onRemove={onRemove} />)}
      </tbody>
    </table>
  )
}

// 분할 패널 1칸(리프) — 드래그 중이면 5분할 드롭존 오버레이로 교체/분할 위치 선택.
// ready=false(시세 응답 대기 중)면 표 대신 로딩을 표시 — 가격 없는 행 노출 방지.
function SectorPane({ sec, rows, sort, onSort, onRemoveRow, onClose, onDrop, dragging, tc, ready }: {
  sec: string; rows: TickerWatch[]; sort: WlSort; onSort: (c: string) => void
  onRemoveRow: (id: number) => void; onClose: (s: string) => void
  onDrop: (target: string, dragged: string, zone: WlZone) => void
  dragging: boolean; tc: { up: string; down: string }; ready: boolean
}) {
  const [zone, setZone] = useState<WlZone | null>(null)
  const calcZone = (e: React.DragEvent): WlZone => {
    const r = e.currentTarget.getBoundingClientRect()
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height
    if (x > 0.32 && x < 0.68 && y > 0.32 && y < 0.68) return 'center'
    const m = Math.min(x, 1 - x, y, 1 - y)
    return m === x ? 'left' : m === 1 - x ? 'right' : m === y ? 'top' : 'bottom'
  }
  const zRect = (z: WlZone): CSSProperties =>
    z === 'center' ? { inset: '24%' }
      : z === 'left' ? { left: 0, top: 0, bottom: 0, width: '50%' }
      : z === 'right' ? { right: 0, top: 0, bottom: 0, width: '50%' }
      : z === 'top' ? { left: 0, right: 0, top: 0, height: '50%' }
      : { left: 0, right: 0, bottom: 0, height: '50%' }
  return (
    <div className="wl-pane"
      onDragOver={dragging ? (e) => { e.preventDefault(); setZone(calcZone(e)) } : undefined}
      onDragLeave={() => setZone(null)}
      onDrop={(e) => { e.preventDefault(); const d = e.dataTransfer.getData('text/plain'); if (d.startsWith('sector:')) onDrop(sec, d.slice(7), zone ?? 'center'); setZone(null) }}
      style={{ position: 'relative', flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', background: 'var(--bg-surface)', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
        <span style={{ fontSize: 12.5, fontWeight: 800, color: 'var(--txt)', whiteSpace: 'nowrap' }}>🏭 {sec}</span>
        <span style={{ fontSize: 10.5, color: 'var(--txt-dim)' }}>· {rows.length}종목</span>
        <button onClick={() => onClose(sec)} title="패널 닫기" style={{ marginLeft: 'auto', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--txt-dim)', fontSize: 13 }}>✕</button>
      </div>
      {/* 패널이 좁아도 현재가·등락%가 잘리지 않도록 필요 시 스크롤(세로 우선, 가로는 협소할 때만) */}
      <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
        {ready ? (
          <SectorTable rows={rows} sort={sort} onSort={onSort} onRemove={onRemoveRow} tc={tc} />
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, height: '100%', minHeight: 120, color: 'var(--txt-muted)', fontSize: 12.5 }}>
            <span className="maestro-spinner" aria-hidden style={{ width: 20, height: 20, borderWidth: 3 }} />
            시세 불러오는 중…
          </div>
        )}
      </div>
      {dragging && zone && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 5, pointerEvents: 'none', background: 'rgba(0,0,0,0.04)' }}>
          <div style={{ position: 'absolute', ...zRect(zone), background: 'color-mix(in srgb, var(--accent) 28%, transparent)', border: '2px solid var(--accent)', borderRadius: 10, transition: 'all 0.12s ease', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <span style={{ fontSize: 12, fontWeight: 800, color: '#fff', textShadow: '0 1px 3px rgba(0,0,0,0.5)' }}>
              {zone === 'center' ? '교체' : zone === 'left' ? '◧ 좌' : zone === 'right' ? '◨ 우' : zone === 'top' ? '⬒ 위' : '⬓ 아래'}
            </span>
          </div>
        </div>
      )}
    </div>
  )
}

// 분할 트리 재귀 렌더 — split은 flex(가로 h / 세로 v), 리프는 SectorPane.
function SplitRender({ node, sectorsMap, sort, onSort, onRemoveRow, onClose, onDrop, dragging, tc, ready }: {
  node: WlNode; sectorsMap: Map<string, TickerWatch[]>; sort: WlSort; onSort: (c: string) => void
  onRemoveRow: (id: number) => void; onClose: (s: string) => void
  onDrop: (target: string, dragged: string, zone: WlZone) => void
  dragging: boolean; tc: { up: string; down: string }; ready: boolean
}) {
  if (node.t === 'leaf') {
    return <SectorPane sec={node.sector} rows={sectorsMap.get(node.sector) ?? []} sort={sort} onSort={onSort} onRemoveRow={onRemoveRow} onClose={onClose} onDrop={onDrop} dragging={dragging} tc={tc} ready={ready} />
  }
  return (
    <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: node.dir === 'h' ? 'row' : 'column', gap: 12, transition: 'flex 0.25s ease' }}>
      <SplitRender node={node.a} sectorsMap={sectorsMap} sort={sort} onSort={onSort} onRemoveRow={onRemoveRow} onClose={onClose} onDrop={onDrop} dragging={dragging} tc={tc} ready={ready} />
      <SplitRender node={node.b} sectorsMap={sectorsMap} sort={sort} onSort={onSort} onRemoveRow={onRemoveRow} onClose={onClose} onDrop={onDrop} dragging={dragging} tc={tc} ready={ready} />
    </div>
  )
}

function WatchlistView({ theme }: { theme: 'dark' | 'light' }) {
  const [items, setItems] = useState<TickerWatch[]>([])
  const [loading, setLoading] = useState(true)
  const [addSym, setAddSym] = useState('')
  const [preview, setPreview] = useState<TickerWatch | null>(null)
  const [previewSector, setPreviewSector] = useState('기타')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  // 분할 레이아웃(이진 트리) — 처음엔 null(아무것도 안 띄움)
  const [layout, setLayout] = useState<WlNode | null>(() => { try { return JSON.parse(localStorage.getItem(WL_LAYOUT_KEY) || 'null') } catch { return null } })
  const [sort, setSort] = useState<WlSort>(() => { try { return JSON.parse(localStorage.getItem(WL_SORT_KEY) || 'null') || { col: 'label', dir: 'asc' } } catch { return { col: 'label', dir: 'asc' } } })
  const [dragging, setDragging] = useState(false)
  const dragSectorRef = useRef<string | null>(null)            // 현재 드래그 중인 섹터(순서변경 판별)
  const [dragOverSector, setDragOverSector] = useState<string | null>(null)  // 드롭 위치 표시
  const [favorites, setFavorites] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(WL_FAVS_KEY) || '[]') } catch { return [] } })
  const [sectorOrder, setSectorOrder] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(WL_SECORDER_KEY) || '[]') } catch { return [] } })
  const bootstrapped = useRef(false)
  const chipDownRef = useRef<{ x: number; y: number } | null>(null)  // 섹터 칩 클릭/드래그 판별
  const tc = trendColors(theme)

  // 화면에 띄운 섹터의 종목만 실시간 시세 조회(야후 과부하 방지). 나머지는 메타만.
  const shownSecForLoad = wlLeaves(layout)
  const shownSymbols = useMemo(
    () => items.filter((w) => shownSecForLoad.includes(w.sector || '기타')).map((w) => w.symbol),
    [items, layout]) // eslint-disable-line react-hooks/exhaustive-deps
  // 문자열 키로 안정화 — 배열 identity를 의존성으로 쓰면 응답마다 load가 재생성되어
  // 30초 간격이 아닌 '응답 즉시 재요청' 폭주 루프가 됐다(시세 소스 레이트리밋 유발).
  const symsKey = shownSymbols.join(',')
  // 시세 준비 상태 — 현재 표시 심볼 집합(symsKey)의 시세 응답이 도착하기 전에는
  // 가격 없는 행(가짜 0% 등락)을 노출하지 않고 패널에 로딩을 표시한다.
  const [readyKey, setReadyKey] = useState<string | null>(null)
  const reqSeq = useRef(0)
  const load = useCallback(() => {
    const seq = ++reqSeq.current
    const syms = symsKey ? symsKey.split(',') : []
    api.getWatchlist(syms)
      .then((r) => {
        if (seq !== reqSeq.current) return // 늦게 도착한 이전 응답이 최신 데이터를 덮지 않게
        setItems(r.items)
        setReadyKey(symsKey)
      })
      .catch(() => { if (seq === reqSeq.current) setReadyKey(symsKey) }) // 실패 시 로딩 해제(행은 '—')
      .finally(() => setLoading(false))
  }, [symsKey])
  useEffect(() => {
    load()
    const id = setInterval(() => { if (!document.hidden) load() }, 30_000)
    return () => clearInterval(id)
  }, [load])
  const quotesReady = readyKey === symsKey

  const sectors = useMemo(() => {
    const m = new Map<string, TickerWatch[]>()
    for (const w of items) { const s = w.sector || '기타'; m.set(s, [...(m.get(s) ?? []), w]) }
    return [...m.entries()].map(([sector, rows]) => ({ sector, rows }))
  }, [items])
  const sectorsMap = useMemo(() => new Map(sectors.map((s) => [s.sector, s.rows])), [sectors])
  const sectorNames = sectors.map((s) => s.sector)

  // 존재하지 않는 섹터는 레이아웃에서 정리 + 영속화
  useEffect(() => {
    if (!layout) return
    let pruned: WlNode | null = layout
    for (const s of wlLeaves(layout)) if (!sectorNames.includes(s)) pruned = wlRemove(pruned, s)
    if (pruned !== layout) setLayout(pruned)
  }, [sectorNames]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { localStorage.setItem(WL_LAYOUT_KEY, JSON.stringify(layout)) }, [layout])

  const shown = wlLeaves(layout)
  const sectorOpts = useMemo(() => [...new Set([...sectorNames, ...SECTOR_PRESETS])], [sectorNames])

  // 사이드바 표시 순서(사용자 지정 우선, 미지정은 뒤로)
  const orderedSectors = useMemo(() => {
    const idx = (s: string) => { const i = sectorOrder.indexOf(s); return i < 0 ? 9999 : i }
    return [...sectors].sort((a, b) => idx(a.sector) - idx(b.sector))
  }, [sectors, sectorOrder])
  useEffect(() => { localStorage.setItem(WL_FAVS_KEY, JSON.stringify(favorites)) }, [favorites])
  useEffect(() => { localStorage.setItem(WL_SECORDER_KEY, JSON.stringify(sectorOrder)) }, [sectorOrder])

  // 진입 시 저장된 레이아웃이 없으면 즐겨찾기(최대 4, 설정 순서대로) 자동 표시
  useEffect(() => {
    if (bootstrapped.current || loading) return
    bootstrapped.current = true
    if (!layout && favorites.length) {
      const favSecs = orderedSectors.map((s) => s.sector).filter((s) => favorites.includes(s)).slice(0, 4)
      if (favSecs.length) setLayout(wlBalanced(favSecs))
    }
  }, [loading]) // eslint-disable-line react-hooks/exhaustive-deps

  const toggleFav = (s: string) => setFavorites((prev) => {
    if (prev.includes(s)) return prev.filter((x) => x !== s)
    if (prev.length >= 4) { setErr('섹터 즐겨찾기는 최대 4개까지 가능합니다.'); return prev }
    return [...prev, s]
  })
  const moveSector = (s: string, dir: -1 | 1) => setSectorOrder(() => {
    const list = [...new Set([...sectorOrder.filter((x) => sectorNames.includes(x)), ...orderedSectors.map((o) => o.sector)])]
    const i = list.indexOf(s), j = i + dir
    if (i < 0 || j < 0 || j >= list.length) return sectorOrder
    ;[list[i], list[j]] = [list[j], list[i]]
    return list
  })

  // 섹터 칩을 다른 섹터 위치로 드래그 드롭 → 그 자리로 삽입(나머지를 밀어냄)
  const reorderSectorTo = (dragged: string, target: string) => setSectorOrder(() => {
    if (dragged === target) return sectorOrder
    const list = [...new Set([...sectorOrder.filter((x) => sectorNames.includes(x)), ...orderedSectors.map((o) => o.sector)])]
    const from = list.indexOf(dragged)
    if (from < 0) return sectorOrder
    list.splice(from, 1)
    const to = list.indexOf(target)
    if (to < 0) return sectorOrder
    list.splice(to, 0, dragged)   // target 앞에 삽입 → 그 위치로 밀어내기
    return list
  })

  const toggleSector = (s: string) => {
    setLayout((cur) => {
      const leaves = wlLeaves(cur)
      if (leaves.includes(s)) return wlBalanced(leaves.filter((x) => x !== s))
      if (leaves.length >= 4) { setErr('분할은 최대 4개까지 가능합니다(기존 패널을 닫고 추가하세요).'); return cur }
      return wlBalanced([...leaves, s])
    })
  }
  // 드롭: 섹터를 패널 위(존)로 — 이동 시 기존 위치 제거 후 교체/분할
  const dropOnPane = (target: string, dragged: string, zone: WlZone) => {
    if (dragged === target) return
    setLayout((cur) => {
      const moved = wlRemove(cur, dragged)
      if (!moved) return { t: 'leaf', sector: dragged }
      if (!wlLeaves(moved).includes(target)) return moved
      const z: WlZone = (zone !== 'center' && wlLeaves(moved).length >= 4) ? 'center' : zone
      return wlApply(moved, target, dragged, z)
    })
  }
  // 빈 영역에 드롭 → 첫 패널
  const dropOnEmpty = (dragged: string) => setLayout((cur) => cur ? cur : { t: 'leaf', sector: dragged })
  const closePane = (s: string) => setLayout((cur) => wlBalanced(wlLeaves(cur).filter((x) => x !== s)))
  const doSort = (col: string) => setSort((p) => { const next: WlSort = p.col === col ? { col, dir: p.dir === 'asc' ? 'desc' : 'asc' } : { col, dir: 'asc' }; localStorage.setItem(WL_SORT_KEY, JSON.stringify(next)); return next })

  const runPreview = async () => {
    const s = addSym.trim(); if (!s) return
    setBusy(true); setErr(null); setPreview(null)
    try { const q = await api.previewWatch(s); setPreview(q); setPreviewSector(q.sector || '기타') }
    catch (e) { setErr(String(e).replace(/^Error:\s*/, '')) }
    finally { setBusy(false) }
  }
  const confirmAdd = async () => {
    if (!preview) return
    setBusy(true); setErr(null)
    try { await api.addWatch(preview.symbol, undefined, previewSector.trim() || '기타'); setPreview(null); setAddSym(''); load() }
    catch (e) { setErr(String(e).replace(/^Error:\s*/, '')) }
    finally { setBusy(false) }
  }
  const remove = (id: number) => { setItems((p) => p.filter((w) => w.id !== id)); api.deleteWatch(id).catch(load) }
  const resector = (id: number, sector: string) => {
    setItems((p) => p.map((w) => (w.id === id ? { ...w, sector } : w)))
    api.updateWatch(id, { sector }).catch(load)
  }
  const seedHoldings = async () => {
    setBusy(true); setErr(null)
    try {
      const data = await fetchJSON<unknown>('/api/portfolio/holdings')
      const holds = unwrapItems<{ symbol: string; sector?: string }>(data)
      const have = new Set(items.map((w) => w.symbol))
      let added = 0
      for (const hd of holds) {
        if (hd.symbol && !have.has(hd.symbol)) {
          try { await api.addWatch(hd.symbol, undefined, hd.sector || '보유종목'); added++ } catch { /* skip */ }
        }
      }
      if (added === 0) setErr('추가할 새 보유종목이 없습니다(이미 모두 등록됨).')
      load()
    } catch (e) { setErr(String(e).replace(/^Error:\s*/, '')) }
    finally { setBusy(false) }
  }

  if (loading) return <LoadingOverlay label="관심종목을 불러오는 중…" />

  const pmkt = (preview?.market === 'KR' ? 'KR' : 'US') as 'KR' | 'US'
  const pUp = (preview?.change_pct ?? 0) >= 0

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, height: 'calc(100vh - 156px)', overflow: 'hidden' }}>
      {/* 검색 → 프리뷰 → 추가/취소 */}
      <div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input value={addSym} onChange={(e) => setAddSym(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') runPreview() }}
            placeholder="종목 검색 후 Enter (예: 삼성전자, 005930, AAPL, BTC-USD)"
            style={{ flex: '1 1 300px', padding: '8px 12px', fontSize: 13, background: 'var(--bg-surface)', color: 'var(--txt)', border: '1px solid var(--border)', borderRadius: 8 }} />
          <button onClick={runPreview} disabled={busy || !addSym.trim()}
            style={{ padding: '8px 16px', fontSize: 13, fontWeight: 700, cursor: busy ? 'default' : 'pointer', borderRadius: 8, border: '1px solid transparent', background: 'linear-gradient(135deg, var(--accent), var(--accent-p))', color: '#fff', opacity: busy || !addSym.trim() ? 0.5 : 1 }}>
            {busy ? '검색 중…' : '🔎 검색'}
          </button>
          <button onClick={seedHoldings} disabled={busy}
            style={{ padding: '8px 16px', fontSize: 13, fontWeight: 700, cursor: busy ? 'default' : 'pointer', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--txt-muted)' }}>
            📥 보유종목 일괄 추가
          </button>
        </div>
        {err && <div style={{ fontSize: 12, color: 'var(--error)', padding: '8px 12px', marginTop: 8, background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)', borderRadius: 8 }}>{err}</div>}
        {preview && (
          <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', padding: '12px 16px', background: 'var(--bg-card)', border: '1px solid var(--accent)', borderRadius: 12 }}>
            <MarketBadge market={pmkt} size="sm" />
            <span style={{ fontSize: 15, fontWeight: 800, color: 'var(--txt)' }}>{preview.label || preview.symbol}</span>
            <span style={{ fontSize: 12, color: 'var(--txt-muted)' }}>{preview.ticker} · {preview.symbol}</span>
            {preview.market_label && <MarketStateText label={preview.market_label} size={11} />}
            <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--txt)', fontVariantNumeric: 'tabular-nums' }}>{preview.price != null ? fmtPrice(preview.price, pmkt) : '—'}</span>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: pUp ? tc.up : tc.down }}>{`${pUp ? '▲' : '▼'} ${(preview.change_pct ?? 0).toFixed(2)}%`}</span>
            <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 12, color: 'var(--txt-muted)' }}>섹터</span>
              <input value={previewSector} onChange={(e) => setPreviewSector(e.target.value)} list="wl-sectors" placeholder="섹터 선택/입력"
                style={{ width: 140, padding: '6px 10px', fontSize: 12.5, background: 'var(--bg-surface)', color: 'var(--txt)', border: '1px solid var(--border)', borderRadius: 7 }} />
              <datalist id="wl-sectors">{sectorOpts.map((s) => <option key={s} value={s} />)}</datalist>
              <button onClick={confirmAdd} disabled={busy} style={{ padding: '7px 16px', fontSize: 13, fontWeight: 700, cursor: 'pointer', borderRadius: 8, border: 'none', background: 'linear-gradient(135deg, var(--accent), var(--accent-p))', color: '#fff' }}>＋ 추가</button>
              <button onClick={() => setPreview(null)} title="취소" style={{ width: 32, height: 32, borderRadius: 8, cursor: 'pointer', background: 'var(--bg-surface)', border: '1px solid var(--border)', color: 'var(--txt-muted)' }}>✕</button>
            </span>
          </div>
        )}
      </div>

      {items.length === 0 ? (
        <div style={{ padding: '40px 16px', textAlign: 'center', color: 'var(--txt-muted)', fontSize: 13, background: 'var(--bg-card)', border: '1px dashed var(--border)', borderRadius: 12 }}>
          관심종목이 없습니다. 위에서 검색해 추가하거나 <b>📥 보유종목 일괄 추가</b>로 시작하세요.
        </div>
      ) : (
        <div style={{ display: 'flex', gap: 12, alignItems: 'stretch', flex: 1, minHeight: 0 }}>
          {/* 좌측 섹터 배너 — ★즐겨찾기(최대4)·▲▼순서변경·드래그 분할 */}
          <div style={{ flex: '0 0 196px', background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: 12, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{ fontSize: 12.5, fontWeight: 800, color: 'var(--txt)', marginBottom: 10 }}>📂 내 섹터 <span style={{ fontSize: 10, color: 'var(--txt-dim)', fontWeight: 400 }}>· ★ {favorites.length}/4</span></div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, overflowY: 'auto', flex: 1 }}>
              {orderedSectors.map((s, idx) => {
                const on = shown.includes(s.sector)
                const fav = favorites.includes(s.sector)
                return (
                  <div key={s.sector} draggable
                    onDragStart={(e) => { e.dataTransfer.setData('text/plain', `sector:${s.sector}`); dragSectorRef.current = s.sector; setDragging(true) }}
                    onDragEnd={() => { setDragging(false); dragSectorRef.current = null; setDragOverSector(null) }}
                    onDragOver={(e) => e.preventDefault()}
                    onDragEnter={() => { if (dragSectorRef.current && dragSectorRef.current !== s.sector) setDragOverSector(s.sector) }}
                    onDragLeave={() => setDragOverSector((cur) => (cur === s.sector ? null : cur))}
                    onDrop={(e) => {
                      e.preventDefault()
                      const d = e.dataTransfer.getData('text/plain')
                      if (d.startsWith('row:')) resector(Number(d.slice(4)), s.sector)
                      else if (d.startsWith('sector:')) reorderSectorTo(d.slice(7), s.sector)  // 섹터 순서 변경
                      setDragOverSector(null)
                    }}
                    onMouseDown={(e) => { chipDownRef.current = { x: e.clientX, y: e.clientY } }}
                    onMouseUp={(e) => {
                      const d = chipDownRef.current; chipDownRef.current = null
                      // 버튼(★▲▼)이 아니고 거의 안 움직였으면 클릭으로 간주 → 토글(드래그에 안 씹힘)
                      if (d && (e.target as HTMLElement).tagName !== 'BUTTON' && Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) < 6) toggleSector(s.sector)
                    }}
                    title="클릭: 표시 토글 · 위아래로 드래그: 순서 변경 · 오른쪽으로 드래그: 분할/교체 · ★: 즐겨찾기 · ▲▼: 순서 변경"
                    style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '6px 8px', borderRadius: 8, cursor: 'grab', fontSize: 12.5, fontWeight: 700, transition: 'background 0.15s, box-shadow 0.12s', border: `1px solid ${on ? 'transparent' : 'var(--border)'}`, boxShadow: dragOverSector === s.sector ? 'inset 0 3px 0 var(--accent)' : 'none', background: on ? 'linear-gradient(135deg, var(--accent), var(--accent-p))' : 'var(--bg-surface)', color: on ? '#fff' : 'var(--txt-muted)' }}>
                    <button onClick={(e) => { e.stopPropagation(); toggleFav(s.sector) }} title="즐겨찾기" style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, padding: 0, color: fav ? '#fbbf24' : (on ? 'rgba(255,255,255,0.6)' : 'var(--txt-dim)') }}>{fav ? '★' : '☆'}</button>
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', pointerEvents: 'none' }}>🏭 {s.sector} <span style={{ fontSize: 10.5, opacity: 0.8 }}>{s.rows.length}</span></span>
                    <span style={{ display: 'flex', flexDirection: 'column', lineHeight: 0.9 }}>
                      <button onClick={(e) => { e.stopPropagation(); moveSector(s.sector, -1) }} disabled={idx === 0} title="위로" style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 8, padding: '0 1px', color: on ? 'rgba(255,255,255,0.7)' : 'var(--txt-dim)', opacity: idx === 0 ? 0.3 : 1 }}>▲</button>
                      <button onClick={(e) => { e.stopPropagation(); moveSector(s.sector, 1) }} disabled={idx === orderedSectors.length - 1} title="아래로" style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 8, padding: '0 1px', color: on ? 'rgba(255,255,255,0.7)' : 'var(--txt-dim)', opacity: idx === orderedSectors.length - 1 ? 0.3 : 1 }}>▼</button>
                    </span>
                  </div>
                )
              })}
            </div>
            <div style={{ fontSize: 10, color: 'var(--txt-dim)', marginTop: 10, lineHeight: 1.5, flexShrink: 0 }}>★ 즐겨찾기(최대 4)는 진입 시 설정 순서대로 자동 표시. 섹터를 오른쪽으로 끌면 분할·교체.</div>
          </div>

          {/* 우측 분할 영역 */}
          <div onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); const d = e.dataTransfer.getData('text/plain'); if (d.startsWith('sector:') && !layout) dropOnEmpty(d.slice(7)) }}
            style={{ flex: 1, minWidth: 0, display: 'flex' }}>
            {!layout ? (
              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', border: dragging ? '2px dashed var(--accent)' : '2px dashed var(--border)', borderRadius: 12, color: 'var(--txt-muted)', fontSize: 13, textAlign: 'center', transition: 'border-color 0.2s', background: dragging ? 'color-mix(in srgb, var(--accent) 6%, transparent)' : 'transparent' }}>
                좌측 섹터를 이 영역으로 끌어다 놓으면<br />화면이 분할되어 섹터별 비교가 시작됩니다.
              </div>
            ) : (
              <SplitRender node={layout} sectorsMap={sectorsMap} sort={sort} onSort={doSort} onRemoveRow={remove} onClose={closePane} onDrop={dropOnPane} dragging={dragging} tc={tc} ready={quotesReady} />
            )}
          </div>
        </div>
      )}
      <div style={{ fontSize: 11, color: 'var(--txt-dim)', flexShrink: 0 }}>마우스 올리면 1개월 차트 · 컬럼 헤더 클릭으로 정렬(설정 유지) · 섹터 드래그로 분할/교체(최대 4분할) · 30초 자동 갱신</div>
    </div>
  )
}

// ── 시장 지수 패널 (국내 / 해외) ────────────────────────────────────────────
function IndexCard({ ix }: { ix: MarketIndex }) {
  const { theme } = useContext(ThemeContext)
  const up = (ix.change_pct ?? 0) >= 0
  // 한국식 상승빨강/하락파랑 — 라이트 모드는 더 진한 색으로 대비 확보
  const down = theme === 'light' ? '#2563eb' : '#60a5fa'
  const upC = theme === 'light' ? '#dc2626' : '#f87171'
  const col = ix.error ? 'var(--txt-muted)' : up ? upC : down
  const h = useHoverChart(ix.symbol)
  return (
    <div
      ref={h.ref}
      onMouseEnter={h.onMouseEnter}
      onMouseLeave={h.onMouseLeave}
      style={{
        flex: '1 1 150px', minWidth: 140, padding: '10px 14px', cursor: 'help',
        background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 10,
      }}
    >
      <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginBottom: 4 }}>{ix.name}</div>
      <div style={{ fontSize: 17, fontWeight: 700, color: 'var(--txt)', fontVariantNumeric: 'tabular-nums' }}>
        {ix.error || ix.price == null ? '—' : ix.price.toLocaleString(undefined, { maximumFractionDigits: 2 })}
      </div>
      <div style={{ fontSize: 12, fontWeight: 600, color: col, fontVariantNumeric: 'tabular-nums', marginTop: 2 }}>
        {ix.error ? '조회 실패' : `${up ? '▲' : '▼'} ${Math.abs(ix.change ?? 0).toLocaleString(undefined, { maximumFractionDigits: 2 })} (${ix.change_pct?.toFixed(2)}%)`}
      </div>
      {h.open && h.pos && (
        <ChartPopup
          pos={h.pos} name={ix.name}
          sub={ix.error ? undefined : `${up ? '▲' : '▼'} ${ix.change_pct?.toFixed(2)}%`}
          subColor={col} upColor={upC} downColor={down} pts={h.pts}
          info={INDICATOR_TOOLTIPS[ix.symbol]}
        />
      )}
    </div>
  )
}

const _GROUP_ICON: Record<string, string> = { '국내': '🇰🇷', '미국': '🇺🇸', '글로벌': '🌏', '기타': '📊' }

// 한 페이지에서 국내/미국/글로벌/기타 탭을 누르면 아래 카드가 교체되는 구조(주기적 갱신)
function MarketIndices({ groups }: { groups: { key: string; items: MarketIndex[] }[] }) {
  const [active, setActive] = useState(0)
  if (groups.length === 0) return null
  const cur = groups[Math.min(active, groups.length - 1)]
  return (
    <section aria-label="시장 지수" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '12px 14px' }}>
      {/* 탭 — 클릭 시 아래 내용 교체 */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
        {groups.map((g, i) => (
          <button key={g.key} onClick={() => setActive(i)}
            style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '7px 16px', fontSize: 13, fontWeight: 700, cursor: 'pointer', borderRadius: 999,
              border: `1px solid ${i === active ? 'transparent' : 'var(--border)'}`,
              background: i === active ? 'linear-gradient(135deg, var(--accent), var(--accent-p))' : 'var(--bg-surface)',
              color: i === active ? '#fff' : 'var(--txt-muted)' }}>
            <span>{_GROUP_ICON[g.key] ?? '•'}</span>{g.key}
          </button>
        ))}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 10 }}>
        {cur.items.map((ix) => <IndexCard key={ix.symbol} ix={ix} />)}
      </div>
    </section>
  )
}

// ── 포트폴리오 차트 (종목 비율 / 국장·미장 / 섹터 / 평가손익) ────────────────
const CHART_PALETTE = ['#60a5fa', '#34d399', '#a78bfa', '#fbbf24', '#f472b6', '#22d3ee', '#fb923c', '#84cc16', '#f87171', '#c084fc']

function ChartCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ flex: '1 1 300px', minWidth: 280, background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 16px' }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--txt)', marginBottom: 8 }}>{title}</div>
      {children}
    </div>
  )
}

// 자산군 분류 — 레버리지/인버스 ETF > ETF > 개별주
const _ETF_TICKERS = /^(SPY|QQQ|IVV|VOO|VTI|VEA|VWO|SCHD|JEPI|DIA|IWM|TLT|GLD|ARKK|XL[A-Z]|SOXX|SMH)$/i
function assetClass(h: Holding): string {
  const n = (h.name ?? '').toLowerCase()
  const isLev = /레버리지|인버스|곱버스|2배|3배|2x|3x|leverage|inverse|ultra|direxion|soxl|soxs|tqqq|sqqq/.test(n)
  if (isLev) return '레버리지·인버스'
  // 섹터가 'ETF'이거나, 이름/티커에 ETF 단서가 있으면 ETF (실섹터 보유 ETF 오분류 방지)
  const ticker = String(h.symbol ?? '').split('.')[0]
  if ((h.sector || '') === 'ETF' || /etf|kodex|tiger|kbstar|arirang|plus\b/.test(n) || _ETF_TICKERS.test(ticker)) return 'ETF'
  return '개별주'
}

function PortfolioCharts({ holdings, theme, cash, usdKrw }: {
  holdings: Holding[]; theme: 'dark' | 'light'; cash: number; usdKrw: number
}) {
  const txtColor = theme === 'light' ? '#0f172a' : '#e2e8f0'
  const axisColor = theme === 'dark' ? '#94a3b8' : '#64748b'
  // 축 라벨(특히 한글 종목명)은 라이트 배경 대비 위해 더 진한 색
  const labelColor = theme === 'light' ? '#1e293b' : '#cbd5e1'
  const gridColor = theme === 'dark' ? 'rgba(148,163,184,0.14)' : 'rgba(100,116,139,0.16)'
  const connColor = theme === 'light' ? '#475569' : '#94a3b8'
  const valued = useMemo(
    () => holdings
      .map((h) => ({ ...h, krw: h.eval_amount_krw ?? h.eval_amount ?? 0 }))
      .filter((h) => h.krw > 0),
    [holdings],
  )

  const byStock = useMemo(
    () => valued.map((h) => ({ label: h.name ?? h.symbol, value: Math.round(h.krw) }))
      .sort((a, b) => b.value - a.value),
    [valued],
  )
  const byMarket = useMemo(() => {
    const m: Record<string, number> = {}
    for (const h of valued) m[h.market === 'US' ? '미국 (USD)' : '한국 (KRW)'] = (m[h.market === 'US' ? '미국 (USD)' : '한국 (KRW)'] ?? 0) + h.krw
    return Object.entries(m).map(([label, value]) => ({ label, value: Math.round(value) }))
  }, [valued])
  const bySector = useMemo(() => {
    const m: Record<string, number> = {}
    for (const h of valued) { const s = h.sector || '기타'; m[s] = (m[s] ?? 0) + h.krw }
    return Object.entries(m).map(([label, value]) => ({ label, value: Math.round(value) })).sort((a, b) => b.value - a.value)
  }, [valued])
  // 자산군별 (현금 슬라이스 포함)
  const byClass = useMemo(() => {
    const m: Record<string, number> = {}
    for (const h of valued) { const c = assetClass(h); m[c] = (m[c] ?? 0) + h.krw }
    if (cash > 0) m['현금'] = cash
    return Object.entries(m).map(([label, value]) => ({ label, value: Math.round(value) })).sort((a, b) => b.value - a.value)
  }, [valued, cash])
  // 종목별 원화 평가손익 (발산형 바) — 백엔드 eval_pnl_krw 우선
  const byPnl = useMemo(
    () => valued
      .map((h) => ({ label: h.name ?? h.symbol, value: Math.round(h.eval_pnl_krw ?? (h.market === 'US' ? h.eval_pnl * usdKrw : h.eval_pnl)) }))
      .filter((d) => Number.isFinite(d.value) && d.value !== 0)
      .sort((a, b) => b.value - a.value),
    [valued, usdKrw],
  )

  if (valued.length === 0) {
    return (
      <section className="section-card" style={{ marginBottom: 0 }}>
        <h3>포트폴리오 분석</h3>
        <div style={{ fontSize: 13, color: 'var(--txt-muted)' }}>평가금액이 있는 보유 종목이 없습니다.</div>
      </section>
    )
  }

  const donut = (data: { label: string; value: number }[]) => (
    // key에 theme 포함 — 테마 토글 시 차트를 리마운트해 범례/라벨 색을 확실히 갱신
    <PieChart key={theme} dataSource={data} type="doughnut" palette={CHART_PALETTE} innerRadius={0.62} size={{ height: 240 }}>
      <PieSeries argumentField="label" valueField="value">
        <Label visible backgroundColor="none"
          customizeText={(p: { percent: number }) => (p.percent >= 0.05 ? `${(p.percent * 100).toFixed(0)}%` : '')}>
          <Connector visible width={1} color={connColor} />
          <Font color={txtColor} size={11} />
        </Label>
      </PieSeries>
      <Legend visible horizontalAlignment="center" verticalAlignment="bottom" font={{ size: 11, color: txtColor }} />
      <PieTooltip enabled
        customizeTooltip={(a: { argumentText: string; value: number; percent: number }) => ({
          text: `${a.argumentText}: ${(a.value ?? 0).toLocaleString()}원 (${((a.percent ?? 0) * 100).toFixed(1)}%)`,
        })} />
    </PieChart>
  )

  const krwAxisText = (e: { value: string | number | Date }) => {
    const v = Number(e.value)
    const man = v / 10000
    return `${man.toLocaleString('ko-KR', { maximumFractionDigits: 0 })}만`
  }
  // 가로 바의 종목명 라벨 — 긴 한글명은 12자로 잘라 잘림/오버플로 방지
  const nameAxisText = (e: { value: string | number | Date }) => {
    const s = String(e.value)
    return s.length > 12 ? s.slice(0, 12) + '…' : s
  }

  return (
    <section aria-label="포트폴리오 분석" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--txt)' }}>포트폴리오 분석 <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--txt-muted)' }}>· 원화 환산 기준</span></div>
      {/* 구성 비중 도넛 4종 */}
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
        <ChartCard title="종목 비중">{donut(byStock)}</ChartCard>
        <ChartCard title="국가 / 통화 비중">{donut(byMarket)}</ChartCard>
        <ChartCard title="섹터 비중">{donut(bySector)}</ChartCard>
        <ChartCard title="자산군 비중 (현금 포함)">{donut(byClass)}</ChartCard>
      </div>
      {/* 종목별 손익 기여도 (발산형) + 평가금액 순위 */}
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
        <ChartCard title="종목별 평가손익 기여도 (원화)">
          {byPnl.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--txt-muted)', padding: '24px 0', textAlign: 'center' }}>손익 데이터 없음</div>
          ) : (
            <Chart key={theme} dataSource={byPnl} rotated size={{ height: 240 }}
              customizePoint={(p: { value: number }) => ({ color: p.value >= 0 ? trendColors(theme).up : trendColors(theme).down })}>
              <LineSeries argumentField="label" valueField="value" type="bar" />
              <ArgumentAxis><ChartLabel customizeText={nameAxisText}><ChartFont color={labelColor} size={10} /></ChartLabel></ArgumentAxis>
              <ValueAxis><ChartLabel customizeText={krwAxisText}><ChartFont color={axisColor} size={10} /></ChartLabel><Grid visible color={gridColor} /></ValueAxis>
              <ChartLegend visible={false} />
              <ChartTooltip enabled
                customizeTooltip={(a: { argument: string; value: number }) => ({
                  text: `${a.argument}\n평가손익 ${a.value >= 0 ? '+' : ''}${a.value.toLocaleString()}원`,
                })} />
            </Chart>
          )}
        </ChartCard>
        <ChartCard title="종목별 평가금액 순위 (원화)">
          <Chart key={theme} dataSource={byStock} rotated size={{ height: 240 }} palette={CHART_PALETTE}>
            <LineSeries argumentField="label" valueField="value" type="bar" color="#60a5fa" />
            <ArgumentAxis><ChartLabel customizeText={nameAxisText}><ChartFont color={labelColor} size={10} /></ChartLabel></ArgumentAxis>
            <ValueAxis><ChartLabel customizeText={krwAxisText}><ChartFont color={axisColor} size={10} /></ChartLabel><Grid visible color={gridColor} /></ValueAxis>
            <ChartLegend visible={false} />
            <ChartTooltip enabled
              customizeTooltip={(a: { argument: string; value: number }) => ({
                text: `${a.argument}\n평가금액 ${a.value.toLocaleString()}원`,
              })} />
          </Chart>
        </ChartCard>
      </div>
    </section>
  )
}

// ── 장 상태 바 (국장/미장 현재 세션 + ? 툴팁 시간표) ──────────────────────────
// 세션 시간표·판정 로직은 lib/marketSessions.ts 공용 (헤더 시계 호버 팝오버와 공유).

function MarketSessionBar() {
  const [now, setNow] = useState(() => new Date())
  const [hover, setHover] = useState<'KR' | 'US' | null>(null)
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(id)
  }, [])

  const chip = (market: 'KR' | 'US', emoji: string, sessions: Session[]) => {
    const cur = currentSession(market, sessions, now)
    const open = cur !== '장 마감' && cur !== '휴장'
    return (
      <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 6 }}
        onMouseEnter={() => setHover(market)} onMouseLeave={() => setHover(null)}>
        <span style={{ width: 8, height: 8, borderRadius: '50%', background: open ? '#34d399' : 'var(--txt-dim)', boxShadow: open ? '0 0 6px #34d399' : 'none' }} />
        <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--txt)' }}>{emoji} {market === 'KR' ? '국내장' : '미국장'}</span>
        <span style={{ fontSize: 12, color: open ? '#34d399' : 'var(--txt-muted)' }}>{cur}</span>
        <span style={{
          fontSize: 11, width: 15, height: 15, lineHeight: '15px', textAlign: 'center', borderRadius: '50%',
          background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--txt-muted)', cursor: 'help',
        }}>?</span>
        {hover === market && (
          <div style={{
            position: 'absolute', top: '130%', left: 0, zIndex: 30,
            background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 8,
            padding: '10px 12px', boxShadow: '0 6px 20px rgba(0,0,0,0.3)', whiteSpace: 'nowrap',
          }}>
            {sessions.map((s) => {
              const active = currentSession(market, sessions, now) === s.label
              return (
                <div key={s.label} style={{ display: 'flex', justifyContent: 'space-between', gap: 16, fontSize: 12, padding: '2px 0', color: active ? '#34d399' : 'var(--txt-muted)', fontWeight: active ? 700 : 400 }}>
                  <span>{s.label}</span>
                  <span style={{ fontVariantNumeric: 'tabular-nums' }}>{hhmm(s.start)} ~ {endLabel(s.end)}</span>
                </div>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  return (
    <section aria-label="장 상태" style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'center', padding: '12px 16px', background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12 }}>
      {chip('KR', '🇰🇷', KR_SESSIONS)}
      {chip('US', '🇺🇸', US_SESSIONS)}
      <span style={{ marginLeft: 'auto', fontSize: 10, color: 'var(--txt-dim)' }}>KST 기준 · EDT 하절기</span>
    </section>
  )
}

// (구 로컬 Fear & Greed 게이지는 CNN 스타일 공용 컴포넌트 components/FearGreedGauge.tsx로 대체됨)

// 0~100 심리 점수 색 (공포 빨강 → 탐욕 초록)
function sentColor(s: number): string {
  return s < 25 ? '#ef4444' : s < 45 ? '#fb923c' : s < 55 ? '#fbbf24' : s < 75 ? '#84cc16' : '#22c55e'
}

// ── F&G 7개 구성요소 (이미 받는 CNN 데이터) ──────────────────────────────────
function FGComponents({ data }: { data: MarketSentiment | null }) {
  const comps = data?.components ?? []
  if (!data?.available || comps.length === 0) return null
  return (
    <section className="section-card" style={{ marginBottom: 0, flex: '1 1 300px' }}>
      <h3>🧩 심리 구성요소<InfoTip label="CNN 공포·탐욕 7개 구성요소" text="CNN 공포·탐욕 종합지수를 이루는 7개 세부 지표입니다. 각 항목 옆 ⓘ에 산출 방식이 있으며, 모두 0(극공포)~100(극탐욕) 척도입니다." /></h3>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 9, marginTop: 4 }}>
        {comps.map((c) => {
          const col = sentColor(c.score)
          return (
            <div key={c.label} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ width: 112, fontSize: 11.5, color: 'var(--txt-muted)', flexShrink: 0, display: 'flex', alignItems: 'center', whiteSpace: 'nowrap' }}>
                {c.label}<InfoTip label={c.label} text={INDICATOR_TOOLTIPS[c.label]} />
              </span>
              <div style={{ flex: 1, height: 8, background: 'var(--bg-surface)', borderRadius: 5, overflow: 'hidden' }}>
                <div style={{ width: `${Math.min(100, c.score)}%`, height: '100%', background: col, borderRadius: 5 }} />
              </div>
              <span style={{ width: 30, textAlign: 'right', fontSize: 11.5, fontWeight: 700, color: col, fontVariantNumeric: 'tabular-nums' }}>
                {Math.round(c.score)}
              </span>
            </div>
          )
        })}
      </div>
      <div style={{ fontSize: 10, color: 'var(--txt-dim)', marginTop: 10 }}>각 0(극공포)~100(극탐욕) · CNN 기준</div>
    </section>
  )
}

// ── VIX 변동성 게이지 (지수 데이터의 ^VIX 재활용) ────────────────────────────
function VixGauge({ groups, theme }: { groups: { key: string; items: MarketIndex[] }[]; theme: 'dark' | 'light' }) {
  const vix = groups.flatMap((g) => g.items).find((i) => i.symbol === '^VIX')
  const v = vix?.price ?? null
  // 구간: 안정<15 / 보통 15~20 / 경계 20~30 / 공포>30
  const zone = v == null ? { label: '—', col: 'var(--txt-muted)' }
    : v < 15 ? { label: '안정', col: '#22c55e' }
      : v < 20 ? { label: '보통', col: '#84cc16' }
        : v < 30 ? { label: '경계', col: '#fb923c' }
          : { label: '공포', col: '#ef4444' }
  // 0~40 스케일 위 마커 위치
  const pos = v == null ? 0 : Math.min(100, (v / 40) * 100)
  const segColor = theme === 'light' ? '#475569' : '#94a3b8'
  return (
    <section className="section-card" style={{ marginBottom: 0, flex: '1 1 240px' }}>
      <h3>🌪 변동성 VIX<InfoTip label="VIX 변동성 게이지" text={INDICATOR_TOOLTIPS['vix_gauge']} /></h3>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginTop: 2 }}>
        <span style={{ fontSize: 34, fontWeight: 800, color: zone.col, fontVariantNumeric: 'tabular-nums' }}>
          {v == null ? '—' : v.toFixed(2)}
        </span>
        <span style={{ fontSize: 14, fontWeight: 700, color: zone.col }}>{zone.label}</span>
        {vix?.change_pct != null && (
          <span style={{ fontSize: 12, color: vix.change_pct >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)', marginLeft: 'auto', fontVariantNumeric: 'tabular-nums' }}>
            {vix.change_pct >= 0 ? '▲' : '▼'} {Math.abs(vix.change_pct).toFixed(2)}%
          </span>
        )}
      </div>
      {/* 구간 바 + 마커 */}
      <div style={{ position: 'relative', height: 10, borderRadius: 5, marginTop: 14, overflow: 'hidden',
        background: 'linear-gradient(90deg, #22c55e 0%, #84cc16 37.5%, #fb923c 50%, #fb923c 75%, #ef4444 100%)' }}>
      </div>
      {v != null && (
        <div style={{ position: 'relative', height: 0 }}>
          <div style={{ position: 'absolute', top: -13, left: `calc(${pos}% - 4px)`, width: 0, height: 0,
            borderLeft: '5px solid transparent', borderRight: '5px solid transparent', borderTop: `7px solid ${segColor}` }} />
        </div>
      )}
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, color: 'var(--txt-dim)', marginTop: 6 }}>
        <span>0</span><span>15 안정</span><span>20</span><span>30 공포</span><span>40+</span>
      </div>
    </section>
  )
}

// ── 암호화폐 공포·탐욕 지수 (alternative.me) ─────────────────────────────────
function CryptoSentimentCard({ data, theme }: { data: CryptoSentiment | null; theme: 'dark' | 'light' }) {
  if (!data) return null
  const s = data.score
  const col = s == null ? 'var(--txt-muted)' : sentColor(s)
  const segColor = theme === 'light' ? '#475569' : '#94a3b8'
  const pos = s == null ? 0 : Math.min(100, s)
  return (
    <section className="section-card" style={{ marginBottom: 0, flex: '1 1 240px' }}>
      <h3>₿ 암호화폐 심리<InfoTip label="암호화폐 공포·탐욕 지수" text={INDICATOR_TOOLTIPS['crypto_fg']} /></h3>
      {!data.available || s == null ? (
        <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>지수를 불러올 수 없습니다.</div>
      ) : (
        <>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginTop: 2 }}>
            <span style={{ fontSize: 34, fontWeight: 800, color: col, fontVariantNumeric: 'tabular-nums' }}>{Math.round(s)}</span>
            <span style={{ fontSize: 14, fontWeight: 700, color: col }}>{data.label}</span>
          </div>
          <div style={{ position: 'relative', height: 10, borderRadius: 5, marginTop: 14, overflow: 'hidden',
            background: 'linear-gradient(90deg, #ef4444 0%, #fb923c 30%, #fbbf24 50%, #84cc16 70%, #22c55e 100%)' }}>
          </div>
          <div style={{ position: 'relative', height: 0 }}>
            <div style={{ position: 'absolute', top: -13, left: `calc(${pos}% - 4px)`, width: 0, height: 0,
              borderLeft: '5px solid transparent', borderRight: '5px solid transparent', borderTop: `7px solid ${segColor}` }} />
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, color: 'var(--txt-dim)', marginTop: 6 }}>
            <span>0 극공포</span><span>50</span><span>100 극탐욕</span>
          </div>
          <div style={{ fontSize: 10, color: 'var(--txt-dim)', marginTop: 6 }}>주식 심리와 별개 · 위험선호 참고</div>
        </>
      )}
    </section>
  )
}

// ── 자산 규모 흐름 (대시보드 — 시장 심리 아래 컴팩트 라인 차트) ─────────────────
function AssetTrendChart({ theme }: { theme: 'dark' | 'light' }) {
  const [months, setMonths] = useState(3)
  const [rows, setRows] = useState<AssetSnapshot[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const e = new Date()
    const s = new Date(); s.setMonth(s.getMonth() - months)
    setLoading(true)
    api.getSnapshots(localDate(s), localDate(e))
      .then((d) => setRows(d.items))
      .catch(() => setRows([]))
      .finally(() => setLoading(false))
  }, [months])

  const axisColor = theme === 'dark' ? '#94a3b8' : '#64748b'
  const gridColor = theme === 'dark' ? 'rgba(148,163,184,0.14)' : 'rgba(100,116,139,0.16)'

  // 기간 내 변화(첫↔마지막)
  const first = rows[0]?.total_asset
  const last = rows[rows.length - 1]?.total_asset
  const delta = first != null && last != null ? last - first : null
  const deltaPct = delta != null && first ? (delta / first) * 100 : null
  const dColor = delta == null ? 'var(--txt-muted)' : delta > 0 ? 'var(--pnl-up)' : delta < 0 ? 'var(--pnl-down)' : 'var(--txt-muted)'

  return (
    <section className="section-card" style={{ marginBottom: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0 }}>💰 자산 규모 흐름<InfoTip label="자산 규모 흐름" text={INDICATOR_TOOLTIPS['asset_trend']} /></h3>
        {last != null && (
          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--txt)', fontVariantNumeric: 'tabular-nums' }}>
            {fmtKRW(last)}
          </span>
        )}
        {delta != null && deltaPct != null && (
          <span style={{ fontSize: 12, fontWeight: 700, color: dColor, fontVariantNumeric: 'tabular-nums' }}>
            {delta >= 0 ? '▲' : '▼'} {fmtKRW(Math.abs(delta))} ({delta >= 0 ? '+' : '−'}{Math.abs(deltaPct).toFixed(2)}%)
            <span style={{ color: 'var(--txt-muted)', fontWeight: 400, marginLeft: 4 }}>· {months}개월</span>
          </span>
        )}
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 5 }}>
          {([['1M', 1], ['3M', 3], ['6M', 6], ['1Y', 12]] as const).map(([label, m]) => (
            <button key={label} onClick={() => setMonths(m)}
              style={{
                padding: '4px 10px', fontSize: 11, fontWeight: 700, cursor: 'pointer', borderRadius: 7,
                border: `1px solid ${months === m ? 'transparent' : 'var(--border)'}`,
                background: months === m ? 'linear-gradient(135deg, var(--accent), var(--accent-p))' : 'var(--bg-card)',
                color: months === m ? '#fff' : 'var(--txt-muted)',
              }}>
              {label}
            </button>
          ))}
        </span>
      </div>
      {rows.length === 0 ? (
        <div style={{ padding: '28px 0', textAlign: 'center', color: 'var(--txt-muted)', fontSize: 12.5 }}>
          {loading ? '불러오는 중…' : '자산 스냅샷이 매일 00:00에 쌓이면 추이가 표시됩니다. (자산 → 데이터 탭에서 "📸 지금 스냅샷"으로 즉시 기록 가능)'}
        </div>
      ) : (
        <Chart dataSource={rows} key={theme} redrawOnResize height={200}>
          <CommonSeriesSettings argumentField="date" />
          <LineSeries valueField="total_asset" name="기말자산" type="spline" color="#3b82f6" width={2.5} />
          <ArgumentAxis>
            <ChartLabel><ChartFont color={axisColor} size={10} /></ChartLabel>
            <Grid visible color={gridColor} />
          </ArgumentAxis>
          <ValueAxis>
            <ChartLabel customizeText={(e: { value: string | number | Date }) => `${Math.round(Number(e.value) / 10000).toLocaleString('ko-KR')}만`}>
              <ChartFont color={axisColor} size={10} />
            </ChartLabel>
            <Grid visible color={gridColor} />
          </ValueAxis>
          <ChartLegend visible={false} />
          <ChartTooltip enabled
            customizeTooltip={(arg: { argument: string; value: number }) => ({
              text: `${arg.argument}\n기말자산 ${fmtKRW(arg.value)}`,
            })} />
        </Chart>
      )}
    </section>
  )
}

// ── 데이터 탭 — 일별 자산 추이 (라인 그래프 + 테이블 + 기간 설정) ──────────────

function toDateStr(v: unknown): string {
  if (v instanceof Date) return localDate(v)
  if (typeof v === 'string') return v.slice(0, 10)
  return ''
}

interface TrendRow extends AssetSnapshot {
  total_pnl: number  // 총손익 = 평가손익 + 매매손익
}

// ── 보유종목 스냅샷 추이 차트 (상위 종목 평가금액 멀티라인) ──────────────────────
const HOLD_PALETTE = ['#60a5fa', '#34d399', '#a78bfa', '#fbbf24', '#f472b6', '#22d3ee', '#fb923c', '#84cc16']

function HoldingTrendChart({ start, end, theme }: { start: string; end: string; theme: 'dark' | 'light' }) {
  const [rows, setRows] = useState<HoldingSnapshot[]>([])
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let alive = true
    setLoading(true)
    api.getHoldingSnapshots(start, end)
      .then((d) => { if (alive) setRows(d.items) })
      .catch(() => { if (alive) setRows([]) })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [start, end])

  const axisColor = theme === 'dark' ? '#94a3b8' : '#64748b'
  const gridColor = theme === 'dark' ? 'rgba(148,163,184,0.14)' : 'rgba(100,116,139,0.16)'

  // 최신일 평가금액 상위 8종목만 멀티라인 (과밀 방지)
  const { data, names } = useMemo(() => {
    if (rows.length === 0) return { data: [] as Record<string, number | string>[], names: [] as string[] }
    const lastDate = rows[rows.length - 1].date
    const latest = rows.filter((r) => r.date === lastDate)
      .sort((a, b) => b.eval_amount_krw - a.eval_amount_krw).slice(0, 8)
    const top = latest.map((r) => r.name ?? r.symbol)
    const labelOf = (r: HoldingSnapshot) => r.name ?? r.symbol
    const byDate = new Map<string, Record<string, number | string>>()
    for (const r of rows) {
      const lbl = labelOf(r)
      if (!top.includes(lbl)) continue
      const row = byDate.get(r.date) ?? { date: r.date }
      row[lbl] = Math.round(r.eval_amount_krw)
      byDate.set(r.date, row)
    }
    return { data: [...byDate.values()], names: top }
  }, [rows])

  return (
    <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 20px' }}>
      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--txt)', marginBottom: 12 }}>📊 종목별 평가금액 추이 <span style={{ fontSize: 11, color: 'var(--txt-muted)', fontWeight: 400 }}>· 상위 8종목 · 원(KRW)</span></div>
      {data.length === 0 ? (
        <div style={{ padding: '36px 0', textAlign: 'center', color: 'var(--txt-muted)', fontSize: 13 }}>
          {loading ? '불러오는 중…' : '보유종목 스냅샷이 없습니다. "📸 지금 스냅샷"으로 기록하세요.'}
        </div>
      ) : (
        <Chart dataSource={data} key={theme} redrawOnResize palette={HOLD_PALETTE}>
          <CommonSeriesSettings argumentField="date" type="spline" />
          {names.map((n) => <LineSeries key={n} valueField={n} name={n} width={2} />)}
          <ArgumentAxis><ChartLabel><ChartFont color={axisColor} size={10} /></ChartLabel><Grid visible color={gridColor} /></ArgumentAxis>
          <ValueAxis><ChartLabel customizeText={(e: { value: string | number | Date }) => `${Math.round(Number(e.value) / 10000).toLocaleString('ko-KR')}만`}><ChartFont color={axisColor} size={10} /></ChartLabel><Grid visible color={gridColor} /></ValueAxis>
          <ChartLegend visible horizontalAlignment="center" verticalAlignment="bottom" font={{ size: 10, color: axisColor }} />
          <ChartTooltip enabled customizeTooltip={(arg: { seriesName: string; argument: string; value: number }) => ({ text: `${arg.argument}\n${arg.seriesName} ${fmtKRW(arg.value)}` })} />
        </Chart>
      )}
    </div>
  )
}

// ── 보유종목 스냅샷 그리드 (날짜×종목, 편집·삭제) ─────────────────────────────────
function HoldingSnapshotGrid({ start, end }: { start: string; end: string }) {
  const [rows, setRows] = useState<HoldingSnapshot[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [edit, setEdit] = useState<{ date: string; symbol: string } | null>(null)
  const [ev, setEv] = useState({ quantity: '', current_price: '', eval_amount_krw: '', eval_pnl_krw: '', pnl_rate: '' })

  const load = useCallback(async () => {
    setLoading(true)
    try { const d = await api.getHoldingSnapshots(start, end); setRows(d.items); setError(null) }
    catch (e) { setError(String(e)) } finally { setLoading(false) }
  }, [start, end])
  useEffect(() => { load() }, [load])

  const del = useCallback(async (r: HoldingSnapshot) => {
    if (!window.confirm(`${r.date} · ${r.name ?? r.symbol} 스냅샷을 삭제할까요?`)) return
    try { await api.deleteHoldingSnapshot(r.date, r.symbol); await load() } catch (e) { setError(String(e)) }
  }, [load])
  const delDate = useCallback(async (date: string) => {
    if (!window.confirm(`${date} 보유종목 스냅샷 전체를 삭제할까요?`)) return
    try { await api.deleteHoldingSnapshot(date); await load() } catch (e) { setError(String(e)) }
  }, [load])
  const startEdit = (r: HoldingSnapshot) => {
    setEdit({ date: r.date, symbol: r.symbol })
    setEv({ quantity: String(r.quantity), current_price: String(r.current_price),
      eval_amount_krw: String(r.eval_amount_krw), eval_pnl_krw: String(r.eval_pnl_krw), pnl_rate: String(r.pnl_rate) })
  }
  // 수익률 = 평가손익 ÷ 매입금액(=평가금액−평가손익) × 100 — 편집 시 자동 산출
  const derivedRate = (): number => {
    const buy = Number(ev.eval_amount_krw) - Number(ev.eval_pnl_krw)
    return buy ? (Number(ev.eval_pnl_krw) / buy) * 100 : 0
  }
  const save = useCallback(async (r: HoldingSnapshot) => {
    const amt = Number(ev.eval_amount_krw)
    const pnl = Number(ev.eval_pnl_krw)
    const buy = amt - pnl
    const body = {
      quantity: Number(ev.quantity), current_price: Number(ev.current_price),
      eval_amount_krw: amt, eval_pnl_krw: pnl,
      pnl_rate: buy ? (pnl / buy) * 100 : 0,   // 평가금액·손익에서 자동 계산
    }
    if (![body.quantity, body.current_price, body.eval_amount_krw, body.eval_pnl_krw].every(Number.isFinite)) {
      setError('숫자만 입력하세요'); return
    }
    try { await api.updateHoldingSnapshot(r.date, r.symbol, body); setEdit(null); await load() }
    catch (e) { setError(String(e)) }
  }, [ev, load])

  const snapInput: CSSProperties = { width: 84, padding: '3px 6px', fontSize: 11, textAlign: 'right',
    background: 'var(--bg-surface)', color: 'var(--txt)', border: '1px solid var(--accent)', borderRadius: 5 }
  const ordered = [...rows].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.eval_amount_krw - a.eval_amount_krw))

  return (
    <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
      <div style={{ padding: '14px 16px', borderBottom: rows.length > 0 ? '1px solid var(--border)' : 'none', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--txt)' }}>보유종목 일별 스냅샷</span>
        <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>{rows.length}건 · 평가/손익 단위 원(KRW)</span>
      </div>
      {error && <div style={{ padding: '8px 16px', fontSize: 12, color: 'var(--error)' }}>{error}</div>}
      {rows.length === 0 ? (
        <div style={{ padding: '28px 0', textAlign: 'center', color: 'var(--txt-muted)', fontSize: 13 }}>
          {loading ? '불러오는 중…' : '보유종목 스냅샷이 없습니다. "📸 지금 스냅샷"으로 기록하세요.'}
        </div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr style={{ color: 'var(--txt-muted)', textAlign: 'right', background: 'var(--bg-surface)' }}>
                <th style={{ ...TH, textAlign: 'left' }}>날짜</th>
                <th style={{ ...TH, textAlign: 'left' }}>종목</th>
                <th style={TH}>시장</th>
                <th style={TH}>수량</th>
                <th style={TH}>현재가</th>
                <th style={TH}>평가금액(원)</th>
                <th style={TH}>평가손익(원)</th>
                <th style={TH}>수익률</th>
                <th style={{ ...TH, width: 96 }}>관리</th>
              </tr>
            </thead>
            <tbody>
              {ordered.map((r) => {
                const editing = edit?.date === r.date && edit?.symbol === r.symbol
                return (
                  <tr key={`${r.date}__${r.symbol}`} style={{ borderTop: '1px solid var(--border)', color: 'var(--txt)', textAlign: 'right' }}>
                    <td style={{ ...TD, textAlign: 'left', fontWeight: 600 }}>{r.date}
                      <button style={{ ...ICON_BTN, color: 'var(--error)', fontSize: 10, marginLeft: 4 }} title="이 날짜 전체 삭제" onClick={() => delDate(r.date)}>날짜삭제</button>
                    </td>
                    <td style={{ ...TD, textAlign: 'left' }}>{r.name ?? r.symbol}<div style={{ fontSize: 9.5, color: 'var(--txt-muted)' }}>{r.symbol}</div></td>
                    <td style={TD}>{r.market}</td>
                    <td style={TD}>{editing
                      ? <input style={snapInput} value={ev.quantity} inputMode="decimal" onChange={(e) => setEv((v) => ({ ...v, quantity: e.target.value }))} />
                      : r.quantity.toLocaleString(undefined, { maximumFractionDigits: 4 })}</td>
                    <td style={TD}>{editing
                      ? <input style={snapInput} value={ev.current_price} inputMode="decimal" onChange={(e) => setEv((v) => ({ ...v, current_price: e.target.value }))} />
                      : r.current_price.toLocaleString(undefined, { maximumFractionDigits: 2 })}</td>
                    <td style={TD}>{editing
                      ? <input style={snapInput} value={ev.eval_amount_krw} inputMode="numeric" onChange={(e) => setEv((v) => ({ ...v, eval_amount_krw: e.target.value }))} />
                      : fmtKRW(r.eval_amount_krw)}</td>
                    <td style={{ ...TD, color: pnlColor(r.eval_pnl_krw) }}>{editing
                      ? <input style={snapInput} value={ev.eval_pnl_krw} inputMode="numeric" onChange={(e) => setEv((v) => ({ ...v, eval_pnl_krw: e.target.value }))} />
                      : `${r.eval_pnl_krw >= 0 ? '+' : ''}${fmtKRW(r.eval_pnl_krw)}`}</td>
                    <td style={{ ...TD, color: pnlColor(editing ? derivedRate() : r.pnl_rate), fontWeight: 700 }}>{editing
                      ? <span title="평가금액·평가손익에서 자동 계산">{fmtPct(derivedRate())}</span>
                      : fmtPct(r.pnl_rate)}</td>
                    <td style={{ ...TD, whiteSpace: 'nowrap' }}>
                      {editing ? (
                        <>
                          <button style={{ ...ICON_BTN, color: 'var(--success)' }} title="저장" onClick={() => save(r)}>저장</button>
                          <button style={ICON_BTN} title="취소" onClick={() => setEdit(null)}>✕</button>
                        </>
                      ) : (
                        <>
                          <button style={ICON_BTN} title="수정" onClick={() => startEdit(r)}>✏️</button>
                          <button style={{ ...ICON_BTN, color: 'var(--error)' }} title="삭제" onClick={() => del(r)}>🗑️</button>
                        </>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function DataView({ theme }: { theme: 'dark' | 'light' }) {
  // 기본: 최근 1개월 (오늘 − 1달 ~ 오늘)
  const [start, setStart] = useState(() => {
    const d = new Date(); d.setMonth(d.getMonth() - 1); return localDate(d)
  })
  const [end, setEnd] = useState(() => localDate(new Date()))
  const [rows, setRows] = useState<TrendRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [seeding, setSeeding] = useState(false)
  const [view, setView] = useState<'chart' | 'grid'>('chart')
  // 차트 드래그 구간 측정 — 드래그한 X 범위에 포함된 첫·끝 포인트로 차이(금액·%) 계산
  type DxPoint = { getCenterCoord: () => { x: number }; originalArgument: unknown; originalValue: unknown }
  type DxChart = { element: () => HTMLElement; getAllSeries: () => Array<{ getAllPoints: () => DxPoint[] }> }
  const chartRef = useRef<DxChart | null>(null)
  const chartWrapRef = useRef<HTMLDivElement | null>(null)
  const [meas, setMeas] = useState<{ a: { arg: string; val: number }; b: { arg: string; val: number } } | null>(null)
  const [dragBand, setDragBand] = useState<{ x0: number; x1: number } | null>(null)  // wrapper 기준 px
  const wrapX = (clientX: number) => {
    const r = chartWrapRef.current?.getBoundingClientRect()
    return r ? clientX - r.left : clientX
  }
  const onDragDown = (e: React.MouseEvent) => { e.preventDefault(); setMeas(null); const x = wrapX(e.clientX); setDragBand({ x0: x, x1: x }) }
  const onDragMove = (e: React.MouseEvent) => setDragBand((b) => (b ? { ...b, x1: wrapX(e.clientX) } : b))
  const onDragUp = () => setDragBand((b) => { if (b && Math.abs(b.x1 - b.x0) > 4) computeMeas(b); return null })
  const computeMeas = (b: { x0: number; x1: number }) => {
    try {
      const chart = chartRef.current
      const wrap = chartWrapRef.current
      if (!chart || !wrap) return
      const offset = chart.element().getBoundingClientRect().left - wrap.getBoundingClientRect().left
      const lo = Math.min(b.x0, b.x1) - offset
      const hi = Math.max(b.x0, b.x1) - offset
      const inBand = (chart.getAllSeries()[0]?.getAllPoints() ?? [])
        .map((p) => ({ x: p.getCenterCoord().x, arg: String(p.originalArgument ?? ''), val: Number(p.originalValue) }))
        .filter((p) => p.x >= lo && p.x <= hi && isFinite(p.val))
        .sort((m, n) => m.x - n.x)
      if (inBand.length >= 2) {
        const a = inBand[0], z = inBand[inBand.length - 1]
        setMeas({ a: { arg: a.arg, val: a.val }, b: { arg: z.arg, val: z.val } })
      }
    } catch { /* 차트 내부 API 접근 실패 시 무시 */ }
  }

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const data = await api.getSnapshots(start, end)
      setRows(data.items.map((r) => ({ ...r, total_pnl: r.eval_pnl + r.realized_pnl })))
      setError(null)
    } catch (e) {
      setError(String(e))
    } finally {
      setLoading(false)
    }
  }, [start, end])

  useEffect(() => { load() }, [load])

  const seedNow = useCallback(async () => {
    setSeeding(true)
    try { await api.createSnapshotNow(); await load() }
    catch (e) { setError(String(e)) }
    finally { setSeeding(false) }
  }, [load])

  // 스냅샷 행 삭제 (잘못 들어간 데이터 정리)
  const delRow = useCallback(async (date: string) => {
    if (!window.confirm(`${date} 스냅샷을 삭제할까요?`)) return
    try { await api.deleteSnapshot(date); await load() }
    catch (e) { setError(String(e)) }
  }, [load])

  // 스냅샷 행 인라인 수정 (기말자산/평가손익/매매손익)
  const [editDate, setEditDate] = useState<string | null>(null)
  const [editVals, setEditVals] = useState<{ total_asset: string; eval_pnl: string; realized_pnl: string }>(
    { total_asset: '', eval_pnl: '', realized_pnl: '' })
  const startRowEdit = (r: TrendRow) => {
    setEditDate(r.date)
    setEditVals({ total_asset: String(r.total_asset), eval_pnl: String(r.eval_pnl), realized_pnl: String(r.realized_pnl) })
  }
  const saveRowEdit = useCallback(async (date: string) => {
    const ta = Number(editVals.total_asset), ep = Number(editVals.eval_pnl), rp = Number(editVals.realized_pnl)
    if (![ta, ep, rp].every(Number.isFinite)) { setError('숫자만 입력하세요'); return }
    try {
      await api.updateSnapshot(date, { total_asset: ta, eval_pnl: ep, realized_pnl: rp })
      setEditDate(null); await load()
    } catch (e) { setError(String(e)) }
  }, [editVals, load])

  // 차트 축·격자 색 (SVG라 변수 직접 못 씀 — 테마별 직접 지정)
  const axisColor = theme === 'dark' ? '#94a3b8' : '#64748b'
  const gridColor = theme === 'dark' ? 'rgba(148,163,184,0.14)' : 'rgba(100,116,139,0.16)'

  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* 기간 설정 바 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, color: 'var(--txt-muted)', fontWeight: 600 }}>기간</span>
        <DateBox value={start} type="date" displayFormat="yyyy-MM-dd" width={150}
          onValueChanged={(e) => setStart(toDateStr(e.value))} />
        <span style={{ color: 'var(--txt-muted)' }}>~</span>
        <DateBox value={end} type="date" displayFormat="yyyy-MM-dd" width={150}
          onValueChanged={(e) => setEnd(toDateStr(e.value))} />
        {/* 빠른 기간 프리셋 */}
        {([['1M', 1], ['3M', 3], ['6M', 6], ['1Y', 12]] as const).map(([label, months]) => (
          <button key={label}
            onClick={() => {
              const e = new Date(); const s = new Date(); s.setMonth(s.getMonth() - months)
              setStart(localDate(s)); setEnd(localDate(e))
            }}
            style={{ padding: '5px 11px', fontSize: 11, fontWeight: 700, cursor: 'pointer', borderRadius: 7,
              background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)' }}>
            {label}
          </button>
        ))}
        <button onClick={seedNow} disabled={seeding}
          style={{ marginLeft: 'auto', padding: '6px 14px', fontSize: 12, fontWeight: 700, cursor: 'pointer', borderRadius: 8,
            background: 'rgba(59,130,246,0.12)', color: '#60a5fa', border: '1px solid rgba(59,130,246,0.3)', opacity: seeding ? 0.5 : 1 }}>
          {seeding ? '기록 중…' : '📸 지금 스냅샷'}
        </button>
      </div>

      {error && (
        <div style={{ padding: '10px 14px', background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)', borderRadius: 8, fontSize: 12, color: 'var(--error)' }}>
          {error}
        </div>
      )}

      {/* 차트 / 데이터 그리드 서브탭 */}
      <div style={{ display: 'flex', gap: 8 }}>
        {([['chart', '📈 차트'], ['grid', '📋 데이터 그리드']] as const).map(([k, lbl]) => (
          <button key={k} onClick={() => setView(k)}
            style={{ padding: '6px 16px', fontSize: 12, fontWeight: 700, cursor: 'pointer', borderRadius: 999,
              border: `1px solid ${view === k ? 'transparent' : 'var(--border)'}`,
              background: view === k ? 'linear-gradient(135deg, var(--accent), var(--accent-p))' : 'var(--bg-card)',
              color: view === k ? '#fff' : 'var(--txt-muted)' }}>{lbl}</button>
        ))}
      </div>

      {view === 'chart' && (
      <>
      {/* 라인 그래프 — 기말자산 추이 (두 점 클릭으로 구간 차이 측정) */}
      <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 20px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--txt)' }}>📈 기말자산 추이</span>
          {rows.length > 0 && (
            meas ? (() => {
              const diff = meas.b.val - meas.a.val
              const pct = meas.a.val ? (diff / meas.a.val) * 100 : 0
              const c = trendColors(theme); const col = diff >= 0 ? c.up : c.down
              return (
                <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, padding: '4px 12px', borderRadius: 999, background: 'var(--bg-surface)', border: '1px solid var(--border)' }}>
                  <span style={{ color: 'var(--txt-muted)' }}>{meas.a.arg} → {meas.b.arg}</span>
                  <span style={{ fontWeight: 800, color: col }}>{diff >= 0 ? '+' : '−'}{fmtKRW(Math.abs(diff))} ({diff >= 0 ? '+' : ''}{pct.toFixed(2)}%)</span>
                  <button onClick={() => setMeas(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--txt-dim)', fontSize: 12 }}>✕</button>
                </span>
              )
            })() : (
              <span style={{ fontSize: 11.5, color: 'var(--txt-dim)' }}>차트를 가로로 드래그하면 그 구간의 변화(금액·%)를 계산합니다</span>
            )
          )}
        </div>
        {rows.length === 0 ? (
          <div style={{ padding: '36px 0', textAlign: 'center', color: 'var(--txt-muted)', fontSize: 13 }}>
            {loading ? '불러오는 중…' : '해당 기간에 데이터가 없습니다. "📸 지금 스냅샷"으로 첫 데이터를 남겨보세요.'}
          </div>
        ) : (
          <div ref={chartWrapRef} style={{ position: 'relative', userSelect: dragBand ? 'none' : 'auto' }}
            onMouseDown={onDragDown} onMouseMove={onDragMove} onMouseUp={onDragUp} onMouseLeave={onDragUp}>
            <Chart dataSource={rows} key={theme} redrawOnResize
              onInitialized={(e) => { chartRef.current = e.component as unknown as DxChart }}>
              <CommonSeriesSettings argumentField="date" />
              <LineSeries valueField="total_asset" name="기말자산" type="spline" color="#3b82f6" width={2.5} />
              <ArgumentAxis>
                <ChartLabel><ChartFont color={axisColor} size={10} /></ChartLabel>
                <Grid visible color={gridColor} />
              </ArgumentAxis>
              <ValueAxis>
                <ChartLabel customizeText={(e: { value: string | number | Date }) => `${Math.round(Number(e.value) / 10000).toLocaleString('ko-KR')}만`}>
                  <ChartFont color={axisColor} size={10} />
                </ChartLabel>
                <Grid visible color={gridColor} />
              </ValueAxis>
              <ChartLegend visible={false} />
              <ChartTooltip enabled
                customizeTooltip={(arg: { argument: string; value: number }) => ({
                  text: `${arg.argument}\n기말자산 ${fmtKRW(arg.value)}`,
                })} />
            </Chart>
            {/* 드래그 선택 밴드 오버레이 */}
            {dragBand && Math.abs(dragBand.x1 - dragBand.x0) > 2 && (
              <div style={{ position: 'absolute', top: 0, bottom: 0, pointerEvents: 'none',
                left: Math.min(dragBand.x0, dragBand.x1), width: Math.abs(dragBand.x1 - dragBand.x0),
                background: 'color-mix(in srgb, var(--accent) 16%, transparent)',
                borderLeft: '1px solid var(--accent)', borderRight: '1px solid var(--accent)' }} />
            )}
          </div>
        )}
      </div>

      {/* 전일 대비 증감 — 일별 기말자산 변화량 막대 (상승=초록·하강=빨강) */}
      {rows.length > 1 && (() => {
        const c = trendColors(theme)
        const barRows = rows.map((r, i) => ({ date: r.date, delta: i > 0 ? r.total_asset - rows[i - 1].total_asset : 0 }))
        return (
          <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 20px' }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--txt)', marginBottom: 12 }}>📊 전일 대비 증감</div>
            <Chart dataSource={barRows} key={theme} redrawOnResize height={190}
              customizePoint={(p: { value: number }) => ({ color: p.value >= 0 ? c.up : c.down })}>
              <CommonSeriesSettings argumentField="date" />
              <LineSeries valueField="delta" name="전일대비" type="bar" />
              <ArgumentAxis>
                <ChartLabel><ChartFont color={axisColor} size={10} /></ChartLabel>
                <Grid visible color={gridColor} />
              </ArgumentAxis>
              <ValueAxis>
                <ChartLabel customizeText={(e: { value: string | number | Date }) => `${Math.round(Number(e.value) / 10000).toLocaleString('ko-KR')}만`}>
                  <ChartFont color={axisColor} size={10} />
                </ChartLabel>
                <Grid visible color={gridColor} />
              </ValueAxis>
              <ChartLegend visible={false} />
              <ChartTooltip enabled
                customizeTooltip={(arg: { argument: string; value: number }) => ({
                  text: `${arg.argument}\n전일 대비 ${arg.value >= 0 ? '+' : '−'}${fmtKRW(Math.abs(arg.value))}`,
                })} />
            </Chart>
          </div>
        )
      })()}

      {/* 납입원금 vs 평가금액 (간격 = 미실현 손익) + 누적 수익률 */}
      {rows.length > 0 && (
        <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 360px', minWidth: 320, background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 20px' }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--txt)', marginBottom: 12 }}>💵 납입원금 vs 평가금액</div>
            <Chart dataSource={rows} key={theme} redrawOnResize height={200}>
              <CommonSeriesSettings argumentField="date" type="spline" />
              <LineSeries valueField="purchase_amount" name="납입원금" color="#94a3b8" width={2} dashStyle="dash" />
              <LineSeries valueField="eval_amount" name="평가금액" color="#3b82f6" width={2.5} />
              <ArgumentAxis><ChartLabel><ChartFont color={axisColor} size={10} /></ChartLabel><Grid visible color={gridColor} /></ArgumentAxis>
              <ValueAxis><ChartLabel customizeText={(e: { value: string | number | Date }) => `${Math.round(Number(e.value) / 10000).toLocaleString('ko-KR')}만`}><ChartFont color={axisColor} size={10} /></ChartLabel><Grid visible color={gridColor} /></ValueAxis>
              <ChartLegend visible horizontalAlignment="center" verticalAlignment="top" font={{ size: 11, color: axisColor }} />
              <ChartTooltip enabled
                customizeTooltip={(arg: { seriesName: string; argument: string; value: number }) => ({
                  text: `${arg.argument}\n${arg.seriesName} ${fmtKRW(arg.value)}`,
                })} />
            </Chart>
          </div>
          <div style={{ flex: '1 1 360px', minWidth: 320, background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 20px' }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--txt)', marginBottom: 12 }}>📉 누적 수익률 추이</div>
            <Chart dataSource={rows} key={theme} redrawOnResize height={200}>
              <CommonSeriesSettings argumentField="date" />
              <LineSeries valueField="pnl_rate" name="수익률" type="spline" color="#a78bfa" width={2.5} />
              <ArgumentAxis><ChartLabel><ChartFont color={axisColor} size={10} /></ChartLabel><Grid visible color={gridColor} /></ArgumentAxis>
              <ValueAxis><ChartLabel customizeText={(e: { value: string | number | Date }) => `${Number(e.value).toFixed(1)}%`}><ChartFont color={axisColor} size={10} /></ChartLabel><Grid visible color={gridColor} /></ValueAxis>
              <ChartLegend visible={false} />
              <ChartTooltip enabled
                customizeTooltip={(arg: { argument: string; value: number }) => ({
                  text: `${arg.argument}\n수익률 ${arg.value >= 0 ? '+' : ''}${arg.value.toFixed(2)}%`,
                })} />
            </Chart>
          </div>
        </div>
      )}

      <HoldingTrendChart start={start} end={end} theme={theme} />
      </>
      )}

      {view === 'grid' && (
      <>
      {/* 테이블 — 일별 상세 (원화) */}
      <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
        <div style={{ padding: '14px 16px', borderBottom: rows.length > 0 ? '1px solid var(--border)' : 'none', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--txt)' }}>일별 자산 데이터</span>
          <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>{rows.length}건 · 단위 원(KRW)</span>
        </div>
        {rows.length > 0 && (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr style={{ color: 'var(--txt-muted)', textAlign: 'right', background: 'var(--bg-surface)' }}>
                  <th style={{ ...TH, textAlign: 'left' }}>날짜</th>
                  <th style={TH}>기말자산</th>
                  <th style={TH}>총손익 (+/−)</th>
                  <th style={TH}>수익률</th>
                  <th style={TH}>평가손익</th>
                  <th style={TH}>매매손익</th>
                  <th style={{ ...TH, width: 80 }}>관리</th>
                </tr>
              </thead>
              <tbody>
                {[...rows].reverse().map((r) => {
                  const editing = editDate === r.date
                  const snapInput: CSSProperties = { width: 96, padding: '3px 6px', fontSize: 11, textAlign: 'right',
                    background: 'var(--bg-surface)', color: 'var(--txt)', border: '1px solid var(--accent)', borderRadius: 5 }
                  return (
                  <tr key={r.date} style={{ borderTop: '1px solid var(--border)', color: 'var(--txt)', textAlign: 'right' }}>
                    <td style={{ ...TD, textAlign: 'left', fontWeight: 600 }}>{r.date}</td>
                    <td style={TD}>{editing
                      ? <input style={snapInput} value={editVals.total_asset} inputMode="numeric" onChange={(e) => setEditVals((v) => ({ ...v, total_asset: e.target.value }))} />
                      : fmtKRW(r.total_asset)}</td>
                    <td style={{ ...TD, color: pnlColor(r.total_pnl), fontWeight: 700 }}>
                      {r.total_pnl >= 0 ? '+' : ''}{fmtKRW(r.total_pnl)}
                    </td>
                    <td style={{ ...TD, color: pnlColor(r.pnl_rate), fontWeight: 700 }}>{fmtPct(r.pnl_rate)}</td>
                    <td style={{ ...TD, color: pnlColor(r.eval_pnl) }}>{editing
                      ? <input style={snapInput} value={editVals.eval_pnl} inputMode="numeric" onChange={(e) => setEditVals((v) => ({ ...v, eval_pnl: e.target.value }))} />
                      : `${r.eval_pnl >= 0 ? '+' : ''}${fmtKRW(r.eval_pnl)}`}</td>
                    <td style={{ ...TD, color: pnlColor(r.realized_pnl) }}>{editing
                      ? <input style={snapInput} value={editVals.realized_pnl} inputMode="numeric" onChange={(e) => setEditVals((v) => ({ ...v, realized_pnl: e.target.value }))} />
                      : `${r.realized_pnl >= 0 ? '+' : ''}${fmtKRW(r.realized_pnl)}`}</td>
                    <td style={{ ...TD, whiteSpace: 'nowrap' }}>
                      {editing ? (
                        <>
                          <button style={{ ...ICON_BTN, color: 'var(--success)' }} title="저장" onClick={() => saveRowEdit(r.date)}>저장</button>
                          <button style={ICON_BTN} title="취소" onClick={() => setEditDate(null)}>✕</button>
                        </>
                      ) : (
                        <>
                          <button style={ICON_BTN} title="수정" onClick={() => startRowEdit(r)}>✏️</button>
                          <button style={{ ...ICON_BTN, color: 'var(--error)' }} title="삭제" onClick={() => delRow(r.date)}>🗑️</button>
                        </>
                      )}
                    </td>
                  </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <HoldingSnapshotGrid start={start} end={end} />
      </>
      )}
    </section>
  )
}

const TH: CSSProperties = { padding: '10px 14px', fontSize: 11, fontWeight: 600, whiteSpace: 'nowrap' }
const TD: CSSProperties = { padding: '9px 14px', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }
