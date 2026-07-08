import type { CSSProperties } from 'react'

// 시장(국장/미장) · 장상태(정규장/프리장/애프터/장마감) 표기를 시스템 전체에서 통일.
// 증권 보유종목·관심종목·검색 프리뷰·대시보드·메모리북이 모두 이 컴포넌트를 사용한다.

export type Market = 'KR' | 'US'

export const MKT: Record<Market, { label: string; color: string; bg: string }> = {
  KR: { label: '국장', color: '#22c55e', bg: 'rgba(34,197,94,0.16)' },
  US: { label: '미장', color: '#60a5fa', bg: 'rgba(96,165,250,0.16)' },
}

export function marketKind(market?: string | null): Market {
  return market === 'KR' ? 'KR' : 'US'
}

// 장상태 색 — 정규장=초록, 장마감=흐림, 그 외(프리장/애프터)=주황
export function marketStateColor(label?: string | null): string {
  if (!label) return 'var(--txt-dim)'
  if (label === '정규장') return '#22c55e'
  if (label === '장마감') return 'var(--txt-dim)'
  return '#fbbf24'
}

// 국장/미장 알약 배지
export function MarketBadge({ market, size = 'md', style }: {
  market?: string | null
  size?: 'sm' | 'md'
  style?: CSSProperties
}) {
  const m = MKT[marketKind(market)]
  return (
    <span style={{
      fontSize: size === 'sm' ? 9.5 : 11, fontWeight: 700, padding: '2px 7px',
      borderRadius: 999, background: m.bg, color: m.color, whiteSpace: 'nowrap', ...style,
    }}>{m.label}</span>
  )
}

// 장상태 텍스트(색상 자동)
export function MarketStateText({ label, size = 12 }: { label?: string | null; size?: number }) {
  return <span style={{ fontSize: size, fontWeight: 700, color: marketStateColor(label) }}>{label ?? '—'}</span>
}
