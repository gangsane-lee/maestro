// 미션 입력 경로 배지 (v4: missions.source) — History·Dashboard 공용

export const SOURCE_LABEL: Record<string, { icon: string; text: string; color: string }> = {
  web:      { icon: '🖥', text: 'MAESTRO',  color: '#60a5fa' },
  telegram: { icon: '✈️', text: '텔레그램', color: '#38bdf8' },
  schedule: { icon: '⏰', text: '예약',     color: '#fbbf24' },
  cli:      { icon: '⌨', text: 'CLI',      color: '#94a3b8' },
}

export default function SourceBadge({ source }: { source?: string }) {
  const s = SOURCE_LABEL[source ?? 'web'] ?? SOURCE_LABEL.web
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: s.color }}>
      <span>{s.icon}</span>{s.text}
    </span>
  )
}
