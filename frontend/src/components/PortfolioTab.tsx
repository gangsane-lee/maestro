import Chart, { ArgumentAxis, CommonSeriesSettings, Font as ChartFont, Grid, Label as ChartLabel, Legend as ChartLegend, Series as LineSeries, Tooltip as ChartTooltip, ValueAxis } from 'devextreme-react/chart'
import DateBox from 'devextreme-react/date-box'
import PieChart, { Series as PieSeries, Label, Connector, Legend, Tooltip as PieTooltip, Font } from 'devextreme-react/pie-chart'
import { type CSSProperties, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { api, type AssetSnapshot, type MarketIndex, type MarketSentiment } from '../api/client'
import { ThemeContext } from '../App'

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
  sector?: string
  live?: boolean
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

const POLL_INTERVAL_MS = 30_000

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

function fmtKRW(n: number): string {
  return new Intl.NumberFormat('ko-KR', {
    style: 'currency',
    currency: 'KRW',
    maximumFractionDigits: 0,
  }).format(n)
}

function fmtPct(n: number): string {
  const sign = n >= 0 ? '+' : ''
  return `${sign}${n.toFixed(2)}%`
}

function pnlColor(n: number): string {
  if (n > 0) return '#22c55e'
  if (n < 0) return '#ef4444'
  return 'var(--txt-muted)'
}

// ── Summary Card ──────────────────────────────────────────────────────────────

interface SummaryCardProps {
  label: string
  value: string
  valueColor?: string
  sub?: string
}

function SummaryCard({ label, value, valueColor, sub }: SummaryCardProps) {
  return (
    <div
      style={{
        flex: '1 1 160px',
        minWidth: 140,
        background: 'var(--bg-card)',
        border: '1px solid var(--border)',
        borderRadius: 12,
        padding: '16px 20px',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      <span style={{ fontSize: 11, color: 'var(--txt-muted)', fontWeight: 500, letterSpacing: '0.4px', textTransform: 'uppercase' }}>
        {label}
      </span>
      <span style={{ fontSize: 18, fontWeight: 700, color: valueColor ?? 'var(--txt)', fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.3px' }}>
        {value}
      </span>
      {sub && (
        <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>{sub}</span>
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
  usdKrw: number  // 미국장 평가손익 원화 환산용 (0이면 환산 생략)
  onEditQty: (v: string) => void
  onEditAvg: (v: string) => void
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
  background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, padding: '2px 5px',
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
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
        <thead>
          <tr>
            <th style={{ ...TH_STYLE, textAlign: 'left' }}>종목명</th>
            <th style={TH_STYLE}>시장</th>
            <th style={TH_STYLE}>잔고</th>
            <th style={TH_STYLE}>매입가</th>
            <th style={TH_STYLE}>현재가</th>
            <th style={TH_STYLE}>평가손익</th>
            <th style={TH_STYLE}>수익률</th>
            <th style={{ ...TH_STYLE, width: 76 }}>관리</th>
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
                <td style={{ ...TD_STYLE, textAlign: 'left' }}>
                  <div style={{ fontWeight: 600, color: 'var(--txt)' }}>{h.name ?? h.symbol}</div>
                  <div style={{ fontSize: 10, color: 'var(--txt-muted)', marginTop: 2 }}>
                    {h.symbol}{h.live === false && <span style={{ color: 'var(--warn)', marginLeft: 6 }}>시세 지연</span>}
                  </div>
                </td>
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
                      <input style={EDIT_INPUT} value={p.editQty} inputMode="decimal"
                        onChange={(e) => p.onEditQty(e.target.value)} aria-label="잔고 수량" />
                    </td>
                    <td style={TD_STYLE}>
                      <input style={EDIT_INPUT} value={p.editAvg} inputMode="decimal"
                        onChange={(e) => p.onEditAvg(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') p.onSaveEdit(h); if (e.key === 'Escape') p.onCancelEdit() }}
                        aria-label="평균 매입가" />
                    </td>
                  </>
                ) : (
                  <>
                    <td style={{ ...TD_STYLE, color: 'var(--txt)' }}>{h.quantity.toLocaleString('ko-KR')}</td>
                    <td style={{ ...TD_STYLE, color: 'var(--txt-muted)' }}>{fmtPrice(h.avg_price, h.market)}</td>
                  </>
                )}
                <td style={{ ...TD_STYLE, color: 'var(--txt)' }}>{fmtPrice(h.current_price, h.market)}</td>
                <td style={{ ...TD_STYLE, color: pnlCol, fontWeight: 600 }}>
                  <div>{h.eval_pnl >= 0 ? '+' : ''}{fmtAmount(h.eval_pnl, h.market)}</div>
                  {h.market === 'US' && p.usdKrw > 0 && (
                    <div style={{ fontSize: 10, color: 'var(--txt-muted)', fontWeight: 500, marginTop: 2 }}>
                      ({h.eval_pnl >= 0 ? '+' : ''}{fmtKRW(h.eval_pnl * p.usdKrw)})
                    </div>
                  )}
                </td>
                <td style={{ ...TD_STYLE, color: pnlCol, fontWeight: 700 }}>{fmtPct(h.pnl_rate)}</td>
                <td style={TD_STYLE}>
                  {editing ? (
                    <span style={{ whiteSpace: 'nowrap' }}>
                      <button style={{ ...ICON_BTN, color: 'var(--success)' }} title="저장" onClick={() => p.onSaveEdit(h)}>저장</button>
                      <button style={ICON_BTN} title="취소" onClick={p.onCancelEdit}>✕</button>
                    </span>
                  ) : (
                    <span style={{ whiteSpace: 'nowrap' }}>
                      <button style={ICON_BTN} title="수정" onClick={() => p.onStartEdit(h)}>✏️</button>
                      <button style={{ ...ICON_BTN, color: 'var(--error)' }} title="삭제" onClick={() => p.onDelete(h)}>🗑</button>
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

export default function PortfolioTab({ onLock }: { onLock?: () => void } = {}) {
  const { theme } = useContext(ThemeContext)
  const [subTab, setSubTab] = useState<'dashboard' | 'assets' | 'data'>('dashboard')
  const [holdings, setHoldings] = useState<Holding[]>([])
  const [balance, setBalance] = useState<Balance>(EMPTY_BALANCE)
  const [indexGroups, setIndexGroups] = useState<{ key: string; items: MarketIndex[] }[]>([])
  const [sentiment, setSentiment] = useState<MarketSentiment | null>(null)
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

  // 편집/추가 상태
  const [editId, setEditId] = useState<number | null>(null)
  const [editQty, setEditQty] = useState('')
  const [editAvg, setEditAvg] = useState('')
  const [adding, setAdding] = useState(false)
  const [addSymbol, setAddSymbol] = useState('')
  const [addQty, setAddQty] = useState('')
  const [addAvg, setAddAvg] = useState('')
  const [mutError, setMutError] = useState<string | null>(null)

  const fetchHoldings = useCallback(async () => {
    try {
      const data = await fetchJSON<unknown>('/api/portfolio/holdings')
      setHoldings(unwrapItems<Holding>(data))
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
      setBalance(data)
      setErrorBalance(null)
    } catch (e) {
      setErrorBalance(String(e))
    } finally {
      setLoadingBalance(false)
    }
  }, [])

  const fetchIndices = useCallback(async () => {
    try {
      const data = await api.getMarketIndices()
      setIndexGroups(data.groups)
    } catch { /* 지수 실패는 무시 (보유 정보는 별개) */ }
    api.getSentiment().then(setSentiment).catch(() => {})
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

  // Mount: balance + indices once; holdings + poll every 30s
  useEffect(() => {
    fetchBalance()
    fetchIndices()
    fetchHoldings()

    timerRef.current = setInterval(() => { fetchHoldings(); fetchIndices() }, POLL_INTERVAL_MS)
    return () => {
      if (timerRef.current !== null) clearInterval(timerRef.current)
    }
  }, [fetchBalance, fetchHoldings, fetchIndices])

  // ── 편집/추가/삭제 핸들러 ──────────────────────────────────────────────────
  const startEdit = useCallback((h: Holding) => {
    setEditId(h.id ?? null)
    setEditQty(String(h.quantity))
    setEditAvg(String(h.avg_price))
    setMutError(null)
  }, [])

  const saveEdit = useCallback(async (h: Holding) => {
    if (h.id == null) return
    const q = Number(editQty), a = Number(editAvg)
    if (!Number.isFinite(q) || !Number.isFinite(a) || q < 0 || a < 0) {
      setMutError('수량·평단가는 0 이상의 숫자여야 합니다'); return
    }
    try {
      await fetch(`/api/portfolio/holdings/${h.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quantity: q, avg_price: a }),
      })
      setEditId(null)
      fetchHoldings(); fetchBalance()
    } catch (e) {
      setMutError(String(e))
    }
  }, [editQty, editAvg, fetchHoldings, fetchBalance])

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

  const addHolding = useCallback(async () => {
    const q = Number(addQty), a = Number(addAvg)
    if (!addSymbol.trim()) { setMutError('티커를 입력하세요'); return }
    if (!Number.isFinite(q) || !Number.isFinite(a) || q <= 0 || a < 0) {
      setMutError('수량·평단가를 올바르게 입력하세요'); return
    }
    setMutError(null)
    try {
      const res = await fetch('/api/portfolio/holdings', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: addSymbol.trim(), quantity: q, avg_price: a }),
      })
      if (!res.ok) throw new Error((await res.json()).detail || res.statusText)
      setAddSymbol(''); setAddQty(''); setAddAvg(''); setAdding(false)
      fetchHoldings(); fetchBalance()
    } catch (e) {
      setMutError(String(e).replace(/^Error:\s*/, ''))
    }
  }, [addSymbol, addQty, addAvg, fetchHoldings, fetchBalance])

  // Derived: compute total buy amount from holdings for summary
  const totalBuyAmount = holdings.reduce((acc, h) => acc + h.avg_price * h.quantity, 0)

  const isLoading = loadingHoldings && loadingBalance

  if (isLoading) {
    return (
      <div style={{ padding: 32, color: 'var(--txt-muted)', fontSize: 13, textAlign: 'center' }}>
        포트폴리오 불러오는 중…
      </div>
    )
  }

  const anyError = errorHoldings || errorBalance
  const hasKR = holdings.some((h) => h.market === 'KR')
  const hasUS = holdings.some((h) => h.market === 'US')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24, paddingBottom: 64 }}>

      {/* 상단 바 — 마지막 새로고침 시각 + LOCK */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <span style={{ fontSize: 12, color: 'var(--txt-muted)' }}>
          {lastUpdated
            ? `마지막 새로고침 ${lastUpdated.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
            : '갱신 대기 중'}
          <span style={{ marginLeft: 8, color: 'var(--txt-muted)', opacity: 0.7 }}>· 30초 자동 갱신</span>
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
        {([['dashboard', '📊 대시보드'], ['assets', '💼 자산'], ['data', '📈 데이터']] as const).map(([k, label]) => (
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

      {subTab === 'dashboard' && (
        <>
          {/* 장 상태 */}
          <MarketSessionBar />
          {/* 시장 지수 — 섹터별 전환 */}
          <MarketIndices groups={indexGroups} />
          {/* 시장 심리 게이지 */}
          <FearGreedGauge data={sentiment} />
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
          />
          <SummaryCard
            label="총평가금액"
            value={loadingBalance ? '…' : fmtKRW(balance.eval_amount)}
          />
          <SummaryCard
            label="총평가손익 (원화/달러)"
            value={loadingBalance ? '…' : `${balance.eval_pnl >= 0 ? '+' : ''}${fmtKRW(balance.eval_pnl)}`}
            valueColor={pnlColor(balance.eval_pnl)}
            sub={loadingBalance || !balance.usd_krw
              ? undefined
              : `${balance.eval_pnl >= 0 ? '+' : '−'}$${Math.abs(balance.eval_pnl / balance.usd_krw).toLocaleString('en-US', { maximumFractionDigits: 2 })}`}
          />
          <SummaryCard
            label="수익률"
            value={loadingBalance ? '…' : fmtPct(balance.pnl_rate)}
            valueColor={pnlColor(balance.pnl_rate)}
            sub={lastUpdated
              ? `최근 갱신 ${lastUpdated.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
              : undefined}
          />
          {/* 예수금 (원화/달러 구분 수동 입력) */}
          <div style={{ flex: '1 1 200px', minWidth: 180, background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 11, color: 'var(--txt-muted)', fontWeight: 500, letterSpacing: '0.4px', textTransform: 'uppercase' }}>예수금 (원화 / 달러)</span>
            {editingCash ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <span style={{ fontSize: 12, color: 'var(--txt-muted)', width: 14 }}>₩</span>
                  <input autoFocus value={cashKrwInput} inputMode="numeric"
                    onChange={(e) => setCashKrwInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') saveCash(); if (e.key === 'Escape') setEditingCash(false) }}
                    placeholder="원화"
                    style={{ flex: 1, padding: '4px 7px', fontSize: 13, background: 'var(--bg-surface)', color: 'var(--txt)', border: '1px solid var(--accent)', borderRadius: 5 }} />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <span style={{ fontSize: 12, color: 'var(--txt-muted)', width: 14 }}>$</span>
                  <input value={cashUsdInput} inputMode="decimal"
                    onChange={(e) => setCashUsdInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') saveCash(); if (e.key === 'Escape') setEditingCash(false) }}
                    placeholder="달러"
                    style={{ flex: 1, padding: '4px 7px', fontSize: 13, background: 'var(--bg-surface)', color: 'var(--txt)', border: '1px solid var(--accent)', borderRadius: 5 }} />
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
          </div>
          <SummaryCard
            label="총자산 (평가+예수금)"
            value={loadingBalance ? '…' : fmtKRW(balance.total_asset ?? balance.eval_amount)}
            valueColor="var(--accent)"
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
              <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>30초마다 자동 갱신</span>
              <button
                onClick={() => { setAdding((v) => !v); setMutError(null) }}
                style={{ padding: '4px 10px', fontSize: 11, cursor: 'pointer', background: 'rgba(59,130,246,0.12)', color: '#60a5fa', border: '1px solid rgba(59,130,246,0.3)', borderRadius: 6 }}
              >
                {adding ? '✕ 닫기' : '＋ 종목 추가'}
              </button>
              <button
                onClick={fetchHoldings}
                disabled={loadingHoldings}
                style={{ padding: '4px 10px', fontSize: 11, cursor: 'pointer', background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)', borderRadius: 6, opacity: loadingHoldings ? 0.5 : 1 }}
                aria-label="보유종목 새로고침"
              >
                새로고침
              </button>
            </span>
          </div>
          {/* 종목 추가 폼 */}
          {adding && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', padding: '12px 16px', borderBottom: '1px solid var(--border)', background: 'var(--bg-card)' }}>
              <input value={addSymbol} onChange={(e) => setAddSymbol(e.target.value)} placeholder="티커 (005930, SOXL)"
                style={{ width: 160, padding: '7px 10px', fontSize: 12, background: 'var(--bg-surface)', color: 'var(--txt)', border: '1px solid var(--border)', borderRadius: 6 }} />
              <input value={addQty} onChange={(e) => setAddQty(e.target.value)} placeholder="수량" inputMode="decimal"
                style={{ width: 90, padding: '7px 10px', fontSize: 12, textAlign: 'right', background: 'var(--bg-surface)', color: 'var(--txt)', border: '1px solid var(--border)', borderRadius: 6 }} />
              <input value={addAvg} onChange={(e) => setAddAvg(e.target.value)} placeholder="평단가(현지통화)" inputMode="decimal"
                onKeyDown={(e) => { if (e.key === 'Enter') addHolding() }}
                style={{ width: 130, padding: '7px 10px', fontSize: 12, textAlign: 'right', background: 'var(--bg-surface)', color: 'var(--txt)', border: '1px solid var(--border)', borderRadius: 6 }} />
              <button className="dash-btn-accent" onClick={addHolding}>추가</button>
              <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>※ 평단가는 KR=원, US=USD 기준</span>
            </div>
          )}
          {mutError && (
            <div style={{ padding: '8px 16px', fontSize: 12, color: 'var(--error)', borderBottom: '1px solid var(--border)' }}>{mutError}</div>
          )}
          {/* 국장 / 미장 구분 */}
          {(['KR', 'US'] as const).map((mkt) => {
            const group = holdings.filter((h) => h.market === mkt)
            if (group.length === 0) return null
            return (
              <div key={mkt}>
                <div style={{
                  padding: '8px 16px', fontSize: 12, fontWeight: 700,
                  color: mkt === 'US' ? '#60a5fa' : '#34d399',
                  background: mkt === 'US' ? 'rgba(59,130,246,0.06)' : 'rgba(16,185,129,0.05)',
                  borderBottom: '1px solid var(--border)',
                }}>
                  {mkt === 'KR' ? '🇰🇷 국내장' : '🇺🇸 미국장'} · {group.length}종목
                </div>
                <HoldingsTable
                  holdings={group}
                  editId={editId}
                  editQty={editQty}
                  editAvg={editAvg}
                  usdKrw={balance.usd_krw ?? 0}
                  onEditQty={setEditQty}
                  onEditAvg={setEditAvg}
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

      {/* Portfolio charts */}
      <PortfolioCharts holdings={holdings} theme={theme} />
      </>
      )}

      {subTab === 'data' && <DataView theme={theme} />}
    </div>
  )
}

// ── 시장 지수 패널 (국내 / 해외) ────────────────────────────────────────────
function IndexCard({ ix }: { ix: MarketIndex }) {
  const up = (ix.change_pct ?? 0) >= 0
  const col = ix.error ? 'var(--txt-muted)' : up ? '#f87171' : '#60a5fa' // 한국식 상승빨강/하락파랑
  return (
    <div style={{
      flex: '1 1 150px', minWidth: 140, padding: '10px 14px',
      background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 10,
    }}>
      <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginBottom: 4 }}>{ix.name}</div>
      <div style={{ fontSize: 17, fontWeight: 700, color: 'var(--txt)', fontVariantNumeric: 'tabular-nums' }}>
        {ix.error || ix.price == null ? '—' : ix.price.toLocaleString(undefined, { maximumFractionDigits: 2 })}
      </div>
      <div style={{ fontSize: 12, fontWeight: 600, color: col, fontVariantNumeric: 'tabular-nums', marginTop: 2 }}>
        {ix.error ? '조회 실패' : `${up ? '▲' : '▼'} ${Math.abs(ix.change ?? 0).toLocaleString(undefined, { maximumFractionDigits: 2 })} (${ix.change_pct?.toFixed(2)}%)`}
      </div>
    </div>
  )
}

function MarketIndices({ groups }: { groups: { key: string; items: MarketIndex[] }[] }) {
  const [active, setActive] = useState(0)
  if (groups.length === 0) return null
  const cur = groups[Math.min(active, groups.length - 1)]
  return (
    <section aria-label="시장 지수" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {/* 섹터 탭 */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {groups.map((g, i) => (
          <button
            key={g.key}
            onClick={() => setActive(i)}
            style={{
              padding: '6px 14px', fontSize: 12, fontWeight: 600, cursor: 'pointer', borderRadius: 999,
              border: `1px solid ${i === active ? 'transparent' : 'var(--border)'}`,
              background: i === active ? 'linear-gradient(135deg, var(--accent), var(--accent-p))' : 'var(--bg-card)',
              color: i === active ? '#fff' : 'var(--txt-muted)',
            }}
          >
            {g.key}
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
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

function PortfolioCharts({ holdings, theme }: { holdings: Holding[]; theme: 'dark' | 'light' }) {
  const txtColor = theme === 'light' ? '#0f172a' : '#e2e8f0'
  const valued = useMemo(
    () => holdings
      .map((h) => ({ ...h, krw: h.eval_amount_krw ?? h.eval_amount ?? 0 }))
      .filter((h) => h.krw > 0),
    [holdings],
  )

  // 종목 비율
  const byStock = useMemo(
    () => valued.map((h) => ({ label: h.name ?? h.symbol, value: Math.round(h.krw) })),
    [valued],
  )
  // 국장/미장 비율
  const byMarket = useMemo(() => {
    const m: Record<string, number> = {}
    for (const h of valued) m[h.market === 'US' ? '미국장' : '국내장'] = (m[h.market === 'US' ? '미국장' : '국내장'] ?? 0) + h.krw
    return Object.entries(m).map(([label, value]) => ({ label, value: Math.round(value) }))
  }, [valued])
  // 섹터 비율
  const bySector = useMemo(() => {
    const m: Record<string, number> = {}
    for (const h of valued) { const s = h.sector || '기타'; m[s] = (m[s] ?? 0) + h.krw }
    return Object.entries(m).map(([label, value]) => ({ label, value: Math.round(value) })).sort((a, b) => b.value - a.value)
  }, [valued])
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
    <PieChart key={theme} dataSource={data} type="doughnut" palette={CHART_PALETTE} innerRadius={0.6} size={{ height: 240 }}>
      <PieSeries argumentField="label" valueField="value">
        <Label visible backgroundColor="none"
          customizeText={(p: { percent: number }) => `${(p.percent * 100).toFixed(1)}%`}>
          <Connector visible width={1} />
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

  return (
    <section aria-label="포트폴리오 분석" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--txt)' }}>포트폴리오 분석 <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--txt-muted)' }}>· 원화 환산 평가금액 기준</span></div>
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
        <ChartCard title="종목 비중">{donut(byStock)}</ChartCard>
        <ChartCard title="국장 / 미장 비중">{donut(byMarket)}</ChartCard>
        <ChartCard title="섹터 비중">{donut(bySector)}</ChartCard>
      </div>
    </section>
  )
}

// ── 장 상태 바 (국장/미장 현재 세션 + ? 툴팁 시간표) ──────────────────────────
// 현지(KST) 시각 기준으로 현재 세션을 계산. minute-of-day로 구간 판정.
interface Session { label: string; start: number; end: number } // 분 단위(자정 기준)

const KR_SESSIONS: Session[] = [
  { label: '프리장(NXT)', start: 8 * 60, end: 8 * 60 + 50 },
  { label: '정규장', start: 9 * 60, end: 15 * 60 + 30 },
  { label: '애프터(NXT)', start: 15 * 60 + 40, end: 20 * 60 },
]
// 미국장 — 이미지의 KST 기준 4세션 (자정 넘김 구간 포함)
const US_SESSIONS: Session[] = [
  { label: '데이마켓', start: 9 * 60, end: 17 * 60 },
  { label: '프리마켓', start: 17 * 60, end: 22 * 60 + 30 },
  { label: '정규장', start: 22 * 60 + 30, end: 24 * 60 + 5 * 60 },   // 22:30~익일 05:00
  { label: '애프터마켓', start: 5 * 60, end: 9 * 60 },
]

function hhmm(mins: number): string {
  const m = ((mins % (24 * 60)) + 24 * 60) % (24 * 60)
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

function currentSession(sessions: Session[], nowMin: number): string {
  for (const s of sessions) {
    // 자정 넘김 구간(end>1440)은 nowMin+1440도 함께 검사
    if ((nowMin >= s.start && nowMin < s.end) || (nowMin + 1440 >= s.start && nowMin + 1440 < s.end)) {
      return s.label
    }
  }
  return '장 마감'
}

function MarketSessionBar() {
  const [nowMin, setNowMin] = useState(() => { const d = new Date(); return d.getHours() * 60 + d.getMinutes() })
  const [hover, setHover] = useState<'KR' | 'US' | null>(null)
  useEffect(() => {
    const id = setInterval(() => { const d = new Date(); setNowMin(d.getHours() * 60 + d.getMinutes()) }, 30_000)
    return () => clearInterval(id)
  }, [])

  const chip = (market: 'KR' | 'US', emoji: string, sessions: Session[]) => {
    const cur = currentSession(sessions, nowMin)
    const open = cur !== '장 마감'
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
              const active = currentSession(sessions, nowMin) === s.label
              return (
                <div key={s.label} style={{ display: 'flex', justifyContent: 'space-between', gap: 16, fontSize: 12, padding: '2px 0', color: active ? '#34d399' : 'var(--txt-muted)', fontWeight: active ? 700 : 400 }}>
                  <span>{s.label}</span>
                  <span style={{ fontVariantNumeric: 'tabular-nums' }}>{hhmm(s.start)} ~ {hhmm(s.end)}</span>
                </div>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  return (
    <section aria-label="장 상태" style={{ display: 'flex', gap: 24, flexWrap: 'wrap', padding: '12px 16px', background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12 }}>
      {chip('KR', '🇰🇷', KR_SESSIONS)}
      {chip('US', '🇺🇸', US_SESSIONS)}
    </section>
  )
}

// ── Fear & Greed 게이지 ───────────────────────────────────────────────────────
function FearGreedGauge({ data }: { data: MarketSentiment | null }) {
  if (!data) return null
  if (!data.available || data.score == null) {
    return (
      <section className="section-card" style={{ marginBottom: 0 }}>
        <h3>😱 시장 심리 (Fear &amp; Greed)</h3>
        <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>지수를 불러올 수 없습니다.</div>
      </section>
    )
  }
  const score = data.score
  // 0(극공포 빨강) → 100(극탐욕 초록) 그라데이션 호
  const color = score < 25 ? '#ef4444' : score < 45 ? '#fb923c' : score < 55 ? '#fbbf24' : score < 75 ? '#84cc16' : '#22c55e'
  // 게이지 확대(240→300). 점수/라벨은 SVG 바깥(아래) HTML로 분리 — 바늘과 겹침 방지
  const W = 300, H = 172, cx = W / 2, cy = H - 14, r = 132
  const needleLen = r - 30
  const needleAngle = ((180 + (score / 100) * 180) * Math.PI) / 180
  const arc = (a0: number, a1: number, col: string) => {
    const p = (a: number) => [cx + r * Math.cos((a * Math.PI) / 180), cy + r * Math.sin((a * Math.PI) / 180)]
    const [x0, y0] = p(a0), [x1, y1] = p(a1)
    return <path d={`M ${x0} ${y0} A ${r} ${r} 0 0 1 ${x1} ${y1}`} fill="none" stroke={col} strokeWidth="18" strokeLinecap="round" />
  }
  return (
    <section className="section-card" style={{ marginBottom: 0 }}>
      <h3>😱 시장 심리 (CNN Fear &amp; Greed)</h3>
      <div style={{ display: 'flex', alignItems: 'center', gap: 28, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
            {/* 5구간 색 호 (180도 반원, 왼쪽=공포 오른쪽=탐욕) */}
            {arc(180, 216, '#ef4444')}
            {arc(216, 252, '#fb923c')}
            {arc(252, 288, '#fbbf24')}
            {arc(288, 324, '#84cc16')}
            {arc(324, 360, '#22c55e')}
            {/* 바늘 */}
            <line x1={cx} y1={cy} x2={cx + needleLen * Math.cos(needleAngle)} y2={cy + needleLen * Math.sin(needleAngle)}
              stroke={color} strokeWidth="4" strokeLinecap="round" />
            <circle cx={cx} cy={cy} r="8" fill={color} />
            {/* 양끝 라벨 */}
            <text x={cx - r + 4} y={cy + 4} textAnchor="start" fontSize="11" fill="var(--txt-muted)">공포</text>
            <text x={cx + r - 4} y={cy + 4} textAnchor="end" fontSize="11" fill="var(--txt-muted)">탐욕</text>
          </svg>
          {/* 점수·라벨 — SVG 아래(바늘 영역 밖)에 크게 표시 */}
          <div style={{ marginTop: -6, textAlign: 'center' }}>
            <div style={{ fontSize: 40, fontWeight: 800, lineHeight: 1, color }}>{Math.round(score)}</div>
            <div style={{ fontSize: 15, fontWeight: 700, color, marginTop: 4 }}>{data.label}</div>
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, color: 'var(--txt-muted)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16 }}><span>어제</span><b style={{ color: 'var(--txt)' }}>{data.prev_close != null ? Math.round(data.prev_close) : '—'}</b></div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16 }}><span>1주 전</span><b style={{ color: 'var(--txt)' }}>{data.prev_week != null ? Math.round(data.prev_week) : '—'}</b></div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16 }}><span>1개월 전</span><b style={{ color: 'var(--txt)' }}>{data.prev_month != null ? Math.round(data.prev_month) : '—'}</b></div>
          <div style={{ fontSize: 10, color: 'var(--txt-dim)', marginTop: 4 }}>0 극공포 · 50 중립 · 100 극탐욕</div>
        </div>
      </div>
    </section>
  )
}

// ── 데이터 탭 — 일별 자산 추이 (라인 그래프 + 테이블 + 기간 설정) ──────────────

function localDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function toDateStr(v: unknown): string {
  if (v instanceof Date) return localDate(v)
  if (typeof v === 'string') return v.slice(0, 10)
  return ''
}

interface TrendRow extends AssetSnapshot {
  total_pnl: number  // 총손익 = 평가손익 + 매매손익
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

      {/* 라인 그래프 — 기말자산 추이 */}
      <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 20px' }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--txt)', marginBottom: 12 }}>📈 기말자산 추이</div>
        {rows.length === 0 ? (
          <div style={{ padding: '36px 0', textAlign: 'center', color: 'var(--txt-muted)', fontSize: 13 }}>
            {loading ? '불러오는 중…' : '해당 기간에 데이터가 없습니다. "📸 지금 스냅샷"으로 첫 데이터를 남겨보세요.'}
          </div>
        ) : (
          <Chart dataSource={rows} key={theme} redrawOnResize>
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
      </div>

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
                </tr>
              </thead>
              <tbody>
                {[...rows].reverse().map((r) => (
                  <tr key={r.date} style={{ borderTop: '1px solid var(--border)', color: 'var(--txt)', textAlign: 'right' }}>
                    <td style={{ ...TD, textAlign: 'left', fontWeight: 600 }}>{r.date}</td>
                    <td style={TD}>{fmtKRW(r.total_asset)}</td>
                    <td style={{ ...TD, color: pnlColor(r.total_pnl), fontWeight: 700 }}>
                      {r.total_pnl >= 0 ? '+' : ''}{fmtKRW(r.total_pnl)}
                    </td>
                    <td style={{ ...TD, color: pnlColor(r.pnl_rate), fontWeight: 700 }}>{fmtPct(r.pnl_rate)}</td>
                    <td style={{ ...TD, color: pnlColor(r.eval_pnl) }}>{r.eval_pnl >= 0 ? '+' : ''}{fmtKRW(r.eval_pnl)}</td>
                    <td style={{ ...TD, color: pnlColor(r.realized_pnl) }}>{r.realized_pnl >= 0 ? '+' : ''}{fmtKRW(r.realized_pnl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  )
}

const TH: CSSProperties = { padding: '10px 14px', fontSize: 11, fontWeight: 600, whiteSpace: 'nowrap' }
const TD: CSSProperties = { padding: '9px 14px', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }
