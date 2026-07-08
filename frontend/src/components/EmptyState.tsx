// 데이터 없음 상태 공통 표시 — 섹션 단위 빈 화면용.
import type { ReactNode } from 'react'

interface Props {
  icon?: string
  message: string
  hint?: ReactNode
}

export default function EmptyState({ icon, message, hint }: Props) {
  return (
    <div style={{ textAlign: 'center', padding: '32px 16px', color: 'var(--txt-muted)' }}>
      {icon && <div style={{ fontSize: 28, marginBottom: 8, opacity: 0.7 }}>{icon}</div>}
      <div style={{ fontSize: 13 }}>{message}</div>
      {hint && <div style={{ fontSize: 12, color: 'var(--txt-dim)', marginTop: 6 }}>{hint}</div>}
    </div>
  )
}
