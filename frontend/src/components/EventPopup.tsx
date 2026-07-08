import type { StudyEntry } from '../api/client'
import { useEsc } from '../lib/useEsc'
import { MarketBadge } from './MarketBadge'

// 일정(event) 상세 팝업 — 대시보드 주간 일정·경제 캘린더 공용.
// CompanyPopup과 동일한 오버레이 패턴(fixed inset:0 + stopPropagation + ESC).

export const EVENT_KIND_LABEL: Record<string, string> = {
  earnings: '실적', rate: '금리', election: '선거', product: '출시', macro: '매크로', other: '기타',
}
export const eventKindColor = (k: string): string =>
  k === 'earnings' ? '#60a5fa' : k === 'rate' ? '#fbbf24' : k === 'election' ? '#f472b6'
  : k === 'product' ? '#34d399' : k === 'macro' ? '#a78bfa' : 'var(--txt-muted)'

const sentColor = (s: string) => (s === 'bull' ? 'var(--pnl-up)' : s === 'bear' ? 'var(--pnl-down)' : 'var(--txt-muted)')
const sentLabel = (s: string) => (s === 'bull' ? '▲ 강세' : s === 'bear' ? '▼ 약세' : '· 중립')
const impColor = (n: number) => (n >= 5 ? '#ef4444' : n >= 4 ? '#fb923c' : n >= 3 ? '#fbbf24' : 'var(--txt-muted)')

function ddayText(dateStr: string): { text: string; hot: boolean } | null {
  if (!dateStr) return null
  const [y, m, d] = dateStr.split('-').map(Number)
  if (!y || !m || !d) return null
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const dd = Math.round((new Date(y, m - 1, d).getTime() - today.getTime()) / 86400000)
  if (dd === 0) return { text: 'D-DAY', hot: true }
  return dd > 0 ? { text: `D-${dd}`, hot: dd <= 7 } : { text: `D+${-dd}`, hot: false }
}

function fmtEventDate(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  if (!y || !m || !d) return dateStr
  const WD = ['일', '월', '화', '수', '목', '금', '토']
  return `${y}년 ${m}월 ${d}일 (${WD[new Date(y, m - 1, d).getDay()]})`
}

export default function EventPopup({ entry, onClose, onOpenCalendar }: {
  entry: StudyEntry
  onClose: () => void
  onOpenCalendar?: () => void  // '경제 캘린더 열기' 버튼 — 캘린더 페이지 내에서는 생략
}) {
  useEsc(true, onClose)
  const dd = ddayText(entry.event_date)
  const kindColor = eventKindColor(entry.event_kind)
  return (
    <div onMouseDown={onClose} style={{ position: 'fixed', inset: 0, zIndex: 1300, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div onMouseDown={(e) => e.stopPropagation()} style={{
        width: 'min(520px, 92vw)', maxHeight: '84vh', overflow: 'hidden', display: 'flex', flexDirection: 'column',
        background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 14, boxShadow: '0 24px 60px rgba(0,0,0,0.45)',
      }}>
        {/* 헤더 — 종류 배지 + 제목 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '14px 18px', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
          <span style={{ fontSize: 11, fontWeight: 800, padding: '3px 10px', borderRadius: 999, background: `color-mix(in srgb, ${kindColor} 16%, transparent)`, color: kindColor }}>
            {EVENT_KIND_LABEL[entry.event_kind] ?? '일정'}
          </span>
          <span style={{ fontSize: 16, fontWeight: 800, color: 'var(--txt)', lineHeight: 1.3 }}>{entry.title}</span>
          <button onClick={onClose} aria-label="닫기" style={{ marginLeft: 'auto', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--txt-muted)', fontSize: 18, flexShrink: 0 }}>✕</button>
        </div>

        {/* 본문 */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* 날짜 + D-day */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--txt)' }}>
              📅 {entry.event_date ? fmtEventDate(entry.event_date) : '날짜 미정 (분기·추정)'}
            </span>
            {dd && (
              <span style={{ fontSize: 12, fontWeight: 800, padding: '2px 10px', borderRadius: 999,
                background: dd.hot ? 'color-mix(in srgb, var(--accent) 18%, transparent)' : 'var(--bg-card)',
                color: dd.hot ? 'var(--accent-p)' : 'var(--txt-muted)',
                border: dd.hot ? '1px solid var(--accent)' : '1px solid var(--border)' }}>
                {dd.text}
              </span>
            )}
          </div>

          {/* 종목·섹터·중요도·방향성 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 12 }}>
            {entry.ticker && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 8, padding: '3px 10px' }}>
                {entry.ticker_market && <MarketBadge market={(entry.ticker_market === 'KR' ? 'KR' : 'US')} size="sm" />}
                <span style={{ fontWeight: 700, color: 'var(--txt)' }}>{entry.ticker_name || entry.ticker}</span>
              </span>
            )}
            {entry.sector && <span style={{ color: 'var(--txt-muted)', background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 999, padding: '2px 10px' }}>🏭 {entry.sector}</span>}
            <span style={{ color: impColor(entry.importance), fontWeight: 700 }} title={`중요도 ${entry.importance}/5`}>
              {'★'.repeat(Math.max(1, Math.min(5, entry.importance)))}
            </span>
            <span style={{ fontWeight: 700, color: sentColor(entry.sentiment) }}>{sentLabel(entry.sentiment)}</span>
          </div>

          {/* 요약 / 본문 */}
          {entry.summary && (
            <div style={{ fontSize: 13, color: 'var(--txt)', lineHeight: 1.6, background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 10, padding: '10px 13px' }}>
              {entry.summary}
            </div>
          )}
          {entry.body && entry.body !== entry.summary && (
            <div style={{ fontSize: 12.5, color: 'var(--txt-muted)', lineHeight: 1.65, whiteSpace: 'pre-wrap' }}>
              {entry.body}
            </div>
          )}

          {/* 태그 */}
          {(entry.tags ?? []).length > 0 && (
            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
              {entry.tags.map((t) => <span key={t} style={{ fontSize: 10.5, color: 'var(--txt-dim)', background: 'var(--bg-card)', borderRadius: 999, padding: '2px 9px' }}>#{t}</span>)}
            </div>
          )}
        </div>

        {/* 푸터 — 열기/닫기 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 18px', borderTop: '1px solid var(--border)', flexShrink: 0 }}>
          <span style={{ fontSize: 10.5, color: 'var(--txt-dim)' }}>ESC로 닫기</span>
          <span style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
            {onOpenCalendar && (
              <button onClick={onOpenCalendar}
                style={{ padding: '7px 16px', fontSize: 13, fontWeight: 700, cursor: 'pointer', borderRadius: 8, border: '1px solid transparent', background: 'linear-gradient(135deg, var(--accent), var(--accent-p))', color: '#fff' }}>
                📅 경제 캘린더 열기
              </button>
            )}
            <button onClick={onClose}
              style={{ padding: '7px 16px', fontSize: 13, fontWeight: 700, cursor: 'pointer', borderRadius: 8, background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)' }}>
              닫기
            </button>
          </span>
        </div>
      </div>
    </div>
  )
}
