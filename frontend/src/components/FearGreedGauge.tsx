import { useEffect, useState, type CSSProperties } from 'react'
import { api, type MarketSentiment } from '../api/client'

// CNN Fear & Greed 스타일 반원 게이지 — 5구간(극도의 공포~극도의 탐욕) + 바늘 + 타임라인.
// 데이터: /api/portfolio/sentiment (CNN 원본, 10분 캐시).

const ZONES = [
  { min: 0, max: 25, en: 'EXTREME FEAR', ko: '극도의 공포', color: '#e8542f' },
  { min: 25, max: 45, en: 'FEAR', ko: '공포', color: '#f59e5b' },
  { min: 45, max: 55, en: 'NEUTRAL', ko: '중립', color: '#b9bec7' },
  { min: 55, max: 75, en: 'GREED', ko: '탐욕', color: '#9fd0a5' },
  { min: 75, max: 100, en: 'EXTREME GREED', ko: '극도의 탐욕', color: '#4faf6e' },
]
const zoneOf = (v: number) => ZONES.find((z) => v < z.max) ?? ZONES[ZONES.length - 1]

// 극좌표 → 직교 (게이지: 180°=0점 좌측 → 0°=100점 우측)
const polar = (cx: number, cy: number, r: number, deg: number) => {
  const rad = (deg * Math.PI) / 180
  return { x: cx + r * Math.cos(rad), y: cy - r * Math.sin(rad) }
}
const scoreToDeg = (v: number) => 180 - (v / 100) * 180

// 도넛 조각 path (반시계 방향 각도 a1>a2)
function ringSlice(cx: number, cy: number, r0: number, r1: number, a1: number, a2: number): string {
  const p1 = polar(cx, cy, r1, a1), p2 = polar(cx, cy, r1, a2)
  const p3 = polar(cx, cy, r0, a2), p4 = polar(cx, cy, r0, a1)
  const large = a1 - a2 > 180 ? 1 : 0
  return `M ${p1.x} ${p1.y} A ${r1} ${r1} 0 ${large} 1 ${p2.x} ${p2.y} L ${p3.x} ${p3.y} A ${r0} ${r0} 0 ${large} 0 ${p4.x} ${p4.y} Z`
}

function TimelineRow({ label, value }: { label: string; value: number | null | undefined }) {
  if (value == null) return null
  const v = Math.round(value)
  const z = zoneOf(v)
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 10.5, color: 'var(--txt-dim)' }}>{label}</div>
        <div style={{ fontSize: 12.5, fontWeight: 800, color: 'var(--txt)' }}>{z.ko}</div>
      </div>
      <div style={{ flex: 1, borderBottom: '2px dotted var(--border)', margin: '0 4px', transform: 'translateY(6px)' }} />
      <span style={{
        width: 34, height: 34, borderRadius: '50%', flexShrink: 0,
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        background: `color-mix(in srgb, ${z.color} 30%, var(--bg-surface))`,
        border: `2px solid ${z.color}`, color: 'var(--txt)',
        fontSize: 13, fontWeight: 800, fontVariantNumeric: 'tabular-nums',
      }}>{v}</span>
    </div>
  )
}

export default function FearGreedGauge() {
  const [data, setData] = useState<MarketSentiment | null>(null)
  useEffect(() => {
    let alive = true
    const load = () => api.getSentiment().then((r) => { if (alive) setData(r) }).catch(() => { if (alive) setData({ available: false }) })
    load()
    const id = window.setInterval(() => { if (!document.hidden) load() }, 10 * 60_000)
    return () => { alive = false; clearInterval(id) }
  }, [])

  const card: CSSProperties = { background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 16px' }

  if (!data) {
    return (
      <div style={card}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'center', padding: '30px 0', color: 'var(--txt-muted)', fontSize: 12.5 }}>
          <span className="maestro-spinner" aria-hidden style={{ width: 18, height: 18, borderWidth: 3 }} />
          Fear & Greed 불러오는 중…
        </div>
      </div>
    )
  }
  if (!data.available || data.score == null) {
    return <div style={card}><div style={{ fontSize: 12, color: 'var(--txt-muted)', padding: '14px 0' }}>Fear & Greed 지수를 불러오지 못했습니다 — 10분마다 자동 재시도합니다.</div></div>
  }

  const score = data.score
  const active = zoneOf(score)
  const W = 420, H = 236, cx = W / 2, cy = 212, R1 = 172, R0 = 104
  const GAP = 2.2   // 구간 사이 각도 간격
  const needleDeg = scoreToDeg(score)
  const nTip = polar(cx, cy, R1 - 14, needleDeg)

  return (
    <div style={card}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
        <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--txt)' }}>😨 Fear & Greed</span>
        <span style={{ fontSize: 12, fontWeight: 800, color: active.color }}>{active.ko}</span>
        <span style={{ marginLeft: 'auto', fontSize: 10.5, color: 'var(--txt-dim)' }}>출처: CNN · 10분 갱신</span>
      </div>

      <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap', alignItems: 'center' }}>
        {/* 게이지 */}
        <div style={{ flex: '1 1 340px', minWidth: 300, maxWidth: 480 }}>
          <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: 'block' }}>
            {ZONES.map((z) => {
              const a1 = scoreToDeg(z.min) - (z.min > 0 ? GAP / 2 : 0)
              const a2 = scoreToDeg(z.max) + (z.max < 100 ? GAP / 2 : 0)
              const on = z === active
              const mid = (scoreToDeg(z.min) + scoreToDeg(z.max)) / 2
              const t = polar(cx, cy, (R0 + R1) / 2, mid)
              return (
                <g key={z.en}>
                  <path d={ringSlice(cx, cy, R0, R1, a1, a2)}
                    fill={on ? `color-mix(in srgb, ${z.color} 34%, var(--bg-surface))` : 'var(--bg-surface)'}
                    stroke={on ? z.color : 'var(--border)'} strokeWidth={on ? 2 : 1} />
                  <text x={t.x} y={t.y} textAnchor="middle" dominantBaseline="middle"
                    transform={`rotate(${90 - mid}, ${t.x}, ${t.y})`}
                    style={{ fontSize: 12, fontWeight: 800, letterSpacing: 0.5,
                      fill: on ? 'var(--txt)' : 'var(--txt-muted)' }}>
                    {z.en}
                  </text>
                </g>
              )
            })}
            {/* 눈금 + 라벨 (25/50/75) */}
            {Array.from({ length: 21 }, (_, i) => i * 5).map((v) => {
              const d = scoreToDeg(v)
              const o = polar(cx, cy, R0 - 4, d), i2 = polar(cx, cy, R0 - (v % 25 === 0 ? 14 : 9), d)
              return <line key={v} x1={o.x} y1={o.y} x2={i2.x} y2={i2.y} stroke="var(--txt-dim)" strokeWidth={v % 25 === 0 ? 1.6 : 0.8} />
            })}
            {[25, 50, 75].map((v) => {
              const t = polar(cx, cy, R0 - 26, scoreToDeg(v))
              return <text key={v} x={t.x} y={t.y} textAnchor="middle" dominantBaseline="middle" style={{ fontSize: 11, fontWeight: 700, fill: 'var(--txt-dim)' }}>{v}</text>
            })}
            <text x={cx - R1 + 20} y={cy + 16} textAnchor="middle" style={{ fontSize: 11, fontWeight: 700, fill: 'var(--txt-dim)' }}>0</text>
            <text x={cx + R1 - 20} y={cy + 16} textAnchor="middle" style={{ fontSize: 11, fontWeight: 700, fill: 'var(--txt-dim)' }}>100</text>
            {/* 바늘 + 점수 */}
            <line x1={cx} y1={cy} x2={nTip.x} y2={nTip.y} stroke="var(--txt)" strokeWidth="6" strokeLinecap="round"
              style={{ transition: 'all 0.6s cubic-bezier(0.22, 1, 0.36, 1)' }} />
            <circle cx={cx} cy={cy} r={40} fill="var(--bg-card)" stroke="var(--border)" strokeWidth="1.5" />
            <text x={cx} y={cy - 4} textAnchor="middle" style={{ fontSize: 30, fontWeight: 800, fill: 'var(--txt)', fontVariantNumeric: 'tabular-nums' }}>
              {Math.round(score)}
            </text>
          </svg>
        </div>

        {/* 타임라인 (전일·1주·1개월·1년) */}
        <div style={{ flex: '1 1 220px', minWidth: 210, maxWidth: 320, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <TimelineRow label="전일 종가" value={data.prev_close} />
          <TimelineRow label="1주 전" value={data.prev_week} />
          <TimelineRow label="1개월 전" value={data.prev_month} />
          <TimelineRow label="1년 전" value={data.prev_year} />
        </div>
      </div>
    </div>
  )
}
