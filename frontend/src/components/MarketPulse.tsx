import { useEffect, useState, type CSSProperties } from 'react'
import {
  api, type InvestorFlowRow,
  type ProgramTradeRow, type StockSignalRow,
} from '../api/client'
import StockHeatmap from './StockHeatmap'
import { MarketBadge } from './MarketBadge'

// 증권 '시장 수급' 서브탭 — 국장 방향을 만드는 수급·미장 신호 모음.
// ① S&P500·러셀2000 섹터 히트맵  ② 외국인·기관 순매수 TOP (KIS 가집계)
// ③ 프로그램매매 일별 순매수     ④ 종목별 공매도·신용잔고 (과열·청산 리스크)
// ⑤ 보유·관심종목 실적 캘린더 + 어닝 서프라이즈 (yfinance)
// 각 섹션은 독립 로딩 — 완료 전에는 데이터(가짜 0값)를 표시하지 않는다.

const card: CSSProperties = { background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 16px' }
const secTitle: CSSProperties = { fontSize: 14, fontWeight: 800, color: 'var(--txt)', display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }
const hint: CSSProperties = { fontSize: 10.5, color: 'var(--txt-dim)', fontWeight: 400 }
const chipBtn = (active: boolean): CSSProperties => ({
  padding: '4px 12px', fontSize: 11.5, fontWeight: 700, cursor: 'pointer', borderRadius: 999,
  border: `1px solid ${active ? 'transparent' : 'var(--border)'}`,
  background: active ? 'linear-gradient(135deg, var(--accent), var(--accent-p))' : 'var(--bg-surface)',
  color: active ? '#fff' : 'var(--txt-muted)',
})

function Loading({ label }: { label: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '26px 0', justifyContent: 'center', color: 'var(--txt-muted)', fontSize: 12.5 }}>
      <span className="maestro-spinner" aria-hidden style={{ width: 18, height: 18, borderWidth: 3 }} />
      {label}
    </div>
  )
}

function Unavailable({ msg }: { msg: string }) {
  return <div style={{ fontSize: 12, color: 'var(--txt-muted)', padding: '14px 0' }}>{msg}</div>
}

// 등락률 → 한국식 색 (상승 빨강 / 하락 파랑) + 강도별 배경
const pctColor = (p: number | null | undefined) =>
  p == null ? 'var(--txt-muted)' : p >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
const fmtPct = (p: number | null | undefined) => (p == null ? '—' : `${p >= 0 ? '+' : ''}${p.toFixed(2)}%`)
const fmtEok = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v) >= 10000 ? `${(Math.abs(v) / 10000).toFixed(1)}조` : `${Math.round(Math.abs(v)).toLocaleString('ko-KR')}억`}`

// ── ② 외국인·기관 순매수 TOP ──────────────────────────────────────────────────
function InvestorFlows() {
  const [rows, setRows] = useState<InvestorFlowRow[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [market, setMarket] = useState('0000')  // 전체/코스피/코스닥
  const [sort, setSort] = useState('0')          // 순매수/순매도

  useEffect(() => {
    let alive = true
    setRows(null)
    const load = () => api.getInvestorFlows(market, sort, '0')
      .then((r) => { if (alive) { setRows(r.available ? r.items : []); setFailed(!r.available) } })
      .catch(() => { if (alive) { setRows([]); setFailed(true) } })
    load()
    const id = window.setInterval(() => { if (!document.hidden) load() }, 120_000)
    return () => { alive = false; clearInterval(id) }
  }, [market, sort])

  // sticky 헤더 — 카드가 우측 열 높이에 맞춰 늘어나고 표 영역만 스크롤되므로 헤더 고정
  const th: CSSProperties = { textAlign: 'right', fontSize: 11, fontWeight: 700, color: 'var(--txt-muted)', padding: '6px 10px', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap', position: 'sticky', top: 0, background: 'var(--bg-card)', zIndex: 1 }
  const td: CSSProperties = { textAlign: 'right', fontSize: 12.5, padding: '6px 10px', borderBottom: '1px solid var(--border)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }

  return (
    // 우측 열(프로그램매매+공매도·신용잔고) 높이에 맞춰 카드 전체가 늘어나도록 flex column.
    // 부모 래퍼가 display:flex라 flex:1로 폭·높이(stretch)를 모두 채운다.
    <div style={{ ...card, flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', boxSizing: 'border-box' }}>
      <div style={{ ...secTitle, flexWrap: 'wrap', flexShrink: 0 }}>
        🏦 외국인·기관 순매수 동향
        <span style={hint}>KIS 장중 가집계 · 금액 기준 TOP 30 · 2분 갱신</span>
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 5, flexWrap: 'wrap' }}>
          {([['0000', '전체'], ['0001', '코스피'], ['1001', '코스닥']] as const).map(([v, l]) => (
            <button key={v} style={chipBtn(market === v)} onClick={() => setMarket(v)}>{l}</button>
          ))}
          <span style={{ width: 6 }} />
          {([['0', '순매수'], ['1', '순매도']] as const).map(([v, l]) => (
            <button key={v} style={chipBtn(sort === v)} onClick={() => setSort(v)}>{l}</button>
          ))}
        </span>
      </div>
      {rows === null ? <Loading label="수급 데이터 불러오는 중…" /> : rows.length === 0 ? (
        <Unavailable msg={failed
          ? 'KIS 수급 데이터를 불러오지 못했습니다 — KIS_APP_KEY 설정과 장 운영시간을 확인하세요. (자동 재시도 중)'
          : '표시할 데이터가 없습니다.'} />
      ) : (
        // 남은 높이를 표가 채우고 넘치면 내부 스크롤 (우측 열과 하단 라인 정렬)
        <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 560 }}>
            <thead>
              <tr>
                <th style={{ ...th, textAlign: 'left' }}>종목</th>
                <th style={th}>현재가</th>
                <th style={th}>등락</th>
                <th style={th}>외국인</th>
                <th style={th}>기관</th>
                <th style={th}>합계</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const sum = r.foreign_net_eok + r.org_net_eok
                return (
                  <tr key={r.symbol}>
                    <td style={{ ...td, textAlign: 'left' }}>
                      <span style={{ fontWeight: 700, color: 'var(--txt)' }}>{r.name}</span>
                      <span style={{ fontSize: 10.5, color: 'var(--txt-dim)', marginLeft: 6 }}>{r.symbol}</span>
                    </td>
                    <td style={{ ...td, color: 'var(--txt)' }}>{r.price.toLocaleString('ko-KR')}</td>
                    <td style={{ ...td, fontWeight: 700, color: pctColor(r.change_pct) }}>{fmtPct(r.change_pct)}</td>
                    <td style={{ ...td, fontWeight: 700, color: pctColor(r.foreign_net_eok) }}>{fmtEok(r.foreign_net_eok)}</td>
                    <td style={{ ...td, fontWeight: 700, color: pctColor(r.org_net_eok) }}>{fmtEok(r.org_net_eok)}</td>
                    <td style={{ ...td, fontWeight: 800, color: pctColor(sum) }}>{fmtEok(sum)}</td>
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

// ── ③ 프로그램매매 일별 (미니 바 차트) ────────────────────────────────────────
function ProgramTrades() {
  const [data, setData] = useState<{ market: string; rows: ProgramTradeRow[] }[] | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let alive = true
    api.getProgramTrades(15)
      .then((r) => { if (alive) { setData(r.available ? r.markets : []); setFailed(!r.available) } })
      .catch(() => { if (alive) { setData([]); setFailed(true) } })
    return () => { alive = false }
  }, [])

  const chart = (label: string, rows: ProgramTradeRow[]) => {
    if (!rows.length) return null
    const asc = [...rows].reverse()  // 과거 → 최신
    const maxAbs = Math.max(1, ...asc.map((r) => Math.abs(r.net_total_eok)))
    const latest = rows[0]
    const W = 320, H = 84, mid = H / 2, bw = W / asc.length
    return (
      <div key={label} style={{ flex: '1 1 340px', minWidth: 300 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 4 }}>
          <span style={{ fontSize: 12.5, fontWeight: 800, color: 'var(--txt)' }}>{label}</span>
          <span style={{ fontSize: 12, fontWeight: 800, color: pctColor(latest.net_total_eok) }}>
            {latest.date.slice(5)} {fmtEok(latest.net_total_eok)}
          </span>
          <span style={hint}>차익 {fmtEok(latest.net_arb_eok)} · 비차익 {fmtEok(latest.net_nonarb_eok)}</span>
        </div>
        <svg width="100%" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ display: 'block', background: 'var(--bg-surface)', borderRadius: 8 }}>
          <line x1="0" y1={mid} x2={W} y2={mid} stroke="var(--border)" strokeWidth="1" />
          {asc.map((r, i) => {
            const h = (Math.abs(r.net_total_eok) / maxAbs) * (mid - 6)
            const up = r.net_total_eok >= 0
            return (
              <rect key={r.date} x={i * bw + 1.5} width={Math.max(2, bw - 3)}
                y={up ? mid - h : mid} height={Math.max(1, h)} rx="1.5"
                fill={up ? 'var(--pnl-up)' : 'var(--pnl-down)'} opacity={i === asc.length - 1 ? 1 : 0.55}>
                <title>{r.date} · {fmtEok(r.net_total_eok)} (거래대금 대비 {r.net_rate.toFixed(2)}%)</title>
              </rect>
            )
          })}
        </svg>
      </div>
    )
  }

  return (
    <div style={card}>
      <div style={secTitle}>📊 프로그램매매 순매수 <span style={hint}>일별 · 최근 15거래일 · 억원 (막대에 마우스=상세)</span></div>
      {data === null ? <Loading label="프로그램매매 불러오는 중…" /> : data.length === 0 || failed ? (
        <Unavailable msg="프로그램매매 데이터를 불러오지 못했습니다 — KIS 설정을 확인하세요." />
      ) : (
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
          {data.map((m) => chart(m.market, m.rows))}
        </div>
      )}
    </div>
  )
}

// ── ④ 공매도·신용잔고 (종목 선택) ─────────────────────────────────────────────
function ShortCreditSignals() {
  const [symbols, setSymbols] = useState<{ code: string; name: string }[]>([])
  const [sel, setSel] = useState('')
  const [data, setData] = useState<{ name: string; short: StockSignalRow[]; credit: StockSignalRow[] } | null>(null)
  const [failed, setFailed] = useState(false)

  // 후보 종목: 보유(KR) + 관심종목(KR) — 메타만 조회(시세 호출 없음)
  useEffect(() => {
    let alive = true
    Promise.allSettled([api.getHoldings(), api.getWatchlist()]).then(([h, w]) => {
      if (!alive) return
      const out = new Map<string, string>()
      if (h.status === 'fulfilled') {
        for (const it of h.value.items) {
          const code = (it.ticker || it.symbol || '').split('.')[0]
          if (it.market === 'KR' && code.length === 6) out.set(code, it.name || code)
        }
      }
      if (w.status === 'fulfilled') {
        for (const it of w.value.items) {
          const code = (it.ticker || it.symbol || '').split('.')[0]
          if (code.length === 6 && /\d/.test(code)) out.set(code, it.label || code)
        }
      }
      const list = [...out.entries()].map(([code, name]) => ({ code, name }))
      setSymbols(list)
      if (list.length && !sel) setSel(list[0].code)
    })
    return () => { alive = false }
  }, [])  // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!sel) return
    let alive = true
    setData(null); setFailed(false)
    api.getStockSignals(sel)
      .then((r) => { if (alive) { setData(r.available ? r : { name: r.name, short: [], credit: [] }); setFailed(!r.available) } })
      .catch(() => { if (alive) { setData({ name: sel, short: [], credit: [] }); setFailed(true) } })
    return () => { alive = false }
  }, [sel])

  const spark = (label: string, rows: { date: string; v: number }[], unit: string, color: string) => {
    if (!rows.length) return <Unavailable msg={`${label} 데이터 없음`} />
    const asc = [...rows].reverse()
    const max = Math.max(0.001, ...asc.map((r) => r.v))
    const latest = rows[0]
    const W = 300, H = 64, bw = W / asc.length
    return (
      <div style={{ flex: '1 1 320px', minWidth: 280 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 4 }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--txt-muted)' }}>{label}</span>
          <span style={{ fontSize: 13.5, fontWeight: 800, color }}>{latest.v.toFixed(2)}{unit}</span>
          <span style={hint}>{latest.date.slice(5)} 기준</span>
        </div>
        <svg width="100%" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ display: 'block', background: 'var(--bg-surface)', borderRadius: 8 }}>
          {asc.map((r, i) => {
            const h = (r.v / max) * (H - 8)
            return (
              <rect key={r.date} x={i * bw + 1.5} width={Math.max(2, bw - 3)} y={H - 2 - h} height={Math.max(1, h)} rx="1.5"
                fill={color} opacity={i === asc.length - 1 ? 1 : 0.5}>
                <title>{r.date} · {r.v.toFixed(2)}{unit}</title>
              </rect>
            )
          })}
        </svg>
      </div>
    )
  }

  return (
    <div style={card}>
      <div style={{ ...secTitle, flexWrap: 'wrap' }}>
        🩳 공매도 · 신용잔고
        <span style={hint}>수급 과열·청산 리스크 신호 · 최근 25거래일</span>
        <select value={sel} onChange={(e) => setSel(e.target.value)}
          style={{ marginLeft: 'auto', background: 'var(--bg-surface)', color: 'var(--txt)', border: '1px solid var(--border)', borderRadius: 8, padding: '5px 10px', fontSize: 12.5 }}>
          {symbols.map((s) => <option key={s.code} value={s.code}>{s.name} ({s.code})</option>)}
        </select>
      </div>
      {!sel ? <Unavailable msg="보유·관심종목에 국내 종목이 없습니다 — 관심종목 탭에서 추가하세요." />
        : data === null ? <Loading label="공매도·신용 데이터 불러오는 중…" />
        : failed ? <Unavailable msg="KIS 공매도·신용 데이터를 불러오지 못했습니다." />
        : (
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
            {spark('공매도 비중 (거래량 대비)', data.short.map((r) => ({ date: r.date, v: r.short_ratio ?? 0 })), '%', '#f472b6')}
            {spark('신용잔고율 (상장주식 대비)', data.credit.map((r) => ({ date: r.date, v: r.loan_rate ?? 0 })), '%', '#fbbf24')}
          </div>
        )}
    </div>
  )
}

export default function MarketPulse() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <StockHeatmap />
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'stretch' }}>
        {/* 좌: 순매수 동향 — 우측 열 높이에 맞춰 stretch (카드 내부 height:100%) */}
        <div style={{ flex: '2 1 560px', minWidth: 0, display: 'flex' }}><InvestorFlows /></div>
        <div style={{ flex: '1 1 340px', minWidth: 300, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <ProgramTrades />
          <ShortCreditSignals />
        </div>
      </div>
      <div style={{ fontSize: 10.5, color: 'var(--txt-dim)' }}>
        <MarketBadge market="KR" size="sm" /> 수급(외인·기관/프로그램/공매도·신용)은 KIS OpenAPI ·{' '}
        <MarketBadge market="US" size="sm" /> 히트맵은 yfinance 기반 — 장 마감 후엔 최종치, 장중엔 잠정치입니다.
      </div>
    </div>
  )
}
