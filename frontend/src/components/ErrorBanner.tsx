// 페이지 공통 알림 배너 — 여러 페이지에 흩어져 있던 동일 마크업을 단일화.
// tone: 'error'(빨강, 기본) | 'notice'(초록, 성공 안내). onDismiss 주면 ✕ 닫기 버튼 표시.

interface Props {
  message: string | null | undefined
  onDismiss?: () => void
  tone?: 'error' | 'notice'
}

const TONE = {
  error: { fg: 'var(--error)', bg: 'rgba(239,68,68,0.08)', bd: 'rgba(239,68,68,0.2)' },
  notice: { fg: 'var(--success)', bg: 'rgba(34,197,94,0.08)', bd: 'rgba(34,197,94,0.25)' },
}

export default function ErrorBanner({ message, onDismiss, tone = 'error' }: Props) {
  if (!message) return null
  const c = TONE[tone]
  return (
    <div style={{
      color: c.fg, fontSize: 13, marginBottom: 16, padding: '10px 14px',
      background: c.bg, borderRadius: 8, border: `1px solid ${c.bd}`,
      display: 'flex', alignItems: 'center', gap: 10,
    }}>
      <span style={{ flex: 1 }}>{message}</span>
      {onDismiss && (
        <button onClick={onDismiss} aria-label="닫기"
          style={{ background: 'none', border: 'none', color: c.fg, cursor: 'pointer', fontSize: 13, flexShrink: 0 }}>
          ✕
        </button>
      )}
    </div>
  )
}
