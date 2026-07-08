import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { api, type EarningsRow } from '../api/client'

// 실적 발표 캘린더 + 어닝 서프라이즈 — 보유·관심종목 (yfinance, 12시간 캐시).
// 경제 캘린더 탭에서 사용 (구 위치: 증권 '시장 수급').

const card: CSSProperties = { background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 16px' }
const hint: CSSProperties = { fontSize: 10.5, color: 'var(--txt-dim)', fontWeight: 400 }
const pctColor = (p: number | null | undefined) =>
  p == null ? 'var(--txt-muted)' : p >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
const fmtPct = (p: number | null | undefined) => (p == null ? '—' : `${p >= 0 ? '+' : ''}${p.toFixed(2)}%`)

export default function EarningsCalendar() {
  const [rows, setRows] = useState<EarningsRow[] | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let alive = true
    api.getEarningsCalendar()
      .then((r) => { if (alive) setRows(r.items) })
      .catch(() => { if (alive) { setRows([]); setFailed(true) } })
    return () => { alive = false }
  }, [])

  const dday = (d: number | null) => d == null ? null : (
    <span style={{ fontSize: 10.5, fontWeight: 800, padding: '2px 9px', borderRadius: 999,
      background: d <= 7 ? 'color-mix(in srgb, var(--accent) 16%, transparent)' : 'var(--bg-surface)',
      color: d <= 7 ? 'var(--accent-p)' : 'var(--txt-muted)' }}>
      {d === 0 ? 'D-DAY' : `D-${d}`}
    </span>
  )
  const upcoming = useMemo(() => (rows ?? []).filter((r) => r.next_date), [rows])
  const surprises = useMemo(() => (rows ?? []).filter((r) => r.surprise_pct != null)
    .sort((a, b) => (b.last_date ?? '').localeCompare(a.last_date ?? '')), [rows])

  return (
    <div style={card}>
      <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--txt)', display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        🗓 실적 발표 캘린더 <span style={hint}>보유·관심종목 · yfinance (미장 위주, 12시간 갱신)</span>
      </div>
      {rows === null ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '26px 0', justifyContent: 'center', color: 'var(--txt-muted)', fontSize: 12.5 }}>
          <span className="maestro-spinner" aria-hidden style={{ width: 18, height: 18, borderWidth: 3 }} />
          실적 일정 불러오는 중… (최초 로드는 수십 초 걸릴 수 있음)
        </div>
      ) : failed ? (
        <div style={{ fontSize: 12, color: 'var(--txt-muted)', padding: '14px 0' }}>실적 일정을 불러오지 못했습니다.</div>
      ) : rows.length === 0 ? (
        <div style={{ fontSize: 12, color: 'var(--txt-muted)', padding: '14px 0' }}>실적 데이터가 있는 보유·관심종목이 없습니다 (미장 종목 위주로 제공됩니다).</div>
      ) : (
        <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 320px', minWidth: 300 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--txt-muted)', marginBottom: 6 }}>⏳ 다가오는 발표 ({upcoming.length})</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {upcoming.slice(0, 10).map((r) => (
                <div key={r.symbol} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', borderRadius: 8, background: 'var(--bg-surface)' }}>
                  {dday(r.d_day)}
                  <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--txt)', flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {r.name} <span style={{ fontSize: 10.5, color: 'var(--txt-dim)' }}>{r.symbol}</span>
                  </span>
                  <span style={{ fontSize: 11.5, color: 'var(--txt-muted)', fontVariantNumeric: 'tabular-nums' }}>{r.next_date}</span>
                  {r.next_eps_est != null && <span style={hint}>EPS 예상 {r.next_eps_est.toFixed(2)}</span>}
                </div>
              ))}
              {upcoming.length === 0 && <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>예정된 발표가 없습니다.</div>}
            </div>
          </div>
          <div style={{ flex: '1 1 320px', minWidth: 300 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--txt-muted)', marginBottom: 6 }}>⚡ 최근 어닝 서프라이즈</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {surprises.slice(0, 10).map((r) => (
                <div key={r.symbol} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', borderRadius: 8, background: 'var(--bg-surface)' }}>
                  <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--txt)', flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {r.name} <span style={{ fontSize: 10.5, color: 'var(--txt-dim)' }}>{r.last_date}</span>
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--txt-muted)', fontVariantNumeric: 'tabular-nums' }}>
                    EPS {r.last_eps?.toFixed(2) ?? '—'}{r.last_eps_est != null ? ` / 예상 ${r.last_eps_est.toFixed(2)}` : ''}
                  </span>
                  <span style={{ fontSize: 12.5, fontWeight: 800, color: pctColor(r.surprise_pct), fontVariantNumeric: 'tabular-nums' }}>
                    {fmtPct(r.surprise_pct)}
                  </span>
                </div>
              ))}
              {surprises.length === 0 && <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>최근 발표 데이터가 없습니다.</div>}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
