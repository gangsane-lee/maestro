import { useEffect, useState, type CSSProperties } from 'react'
import { useNotifications, type ToastData } from '../contexts/notifications'

// 우하단 토스트 — 5초 표시 후 아래로 사라짐. 새 알림은 위로 누적(column-reverse).
const CAT: Record<string, { icon: string; color: string }> = {
  snapshot: { icon: '📸', color: '#22d3ee' },
  news: { icon: '📰', color: '#60a5fa' },
  breaking: { icon: '🚨', color: '#ef4444' },
  chat: { icon: '💬', color: '#a78bfa' },
  memorybook: { icon: '🧠', color: '#34d399' },
  schedule: { icon: '⏰', color: '#fbbf24' },
}

function ToastCard({ t, onDone }: { t: ToastData; onDone: (key: number) => void }) {
  const [leaving, setLeaving] = useState(false)
  useEffect(() => {
    const a = setTimeout(() => setLeaving(true), 5000)   // 5초 표시
    const b = setTimeout(() => onDone(t.key), 5600)       // 퇴장 애니메이션 후 제거
    return () => { clearTimeout(a); clearTimeout(b) }
  }, [t.key, onDone])

  const m = CAT[t.category] ?? { icon: '🔔', color: 'var(--accent)' }
  const dismiss = () => { setLeaving(true); setTimeout(() => onDone(t.key), 400) }

  const card: CSSProperties = {
    width: 320, display: 'flex', gap: 11, padding: '12px 14px', cursor: 'pointer',
    background: 'var(--bg-surface)', border: '1px solid var(--border)', borderLeft: `4px solid ${m.color}`,
    borderRadius: 11, boxShadow: '0 10px 30px rgba(0,0,0,0.35)',
  }
  return (
    <div className={`maestro-toast${leaving ? ' leaving' : ''}`} style={card} onClick={dismiss}>
      <span style={{ fontSize: 18, flexShrink: 0 }}>{m.icon}</span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--txt)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.title}</div>
        {t.message && <div style={{ fontSize: 11.5, color: 'var(--txt-muted)', marginTop: 3, lineHeight: 1.4, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{t.message}</div>}
      </div>
    </div>
  )
}

export default function ToastHost() {
  const { toasts, removeToast } = useNotifications()
  return (
    <div style={{
      position: 'fixed', right: 20, bottom: 20, zIndex: 4000,
      display: 'flex', flexDirection: 'column-reverse', gap: 10, pointerEvents: 'none',
    }}>
      {toasts.map((t) => (
        <div key={t.key} style={{ pointerEvents: 'auto' }}>
          <ToastCard t={t} onDone={removeToast} />
        </div>
      ))}
    </div>
  )
}
