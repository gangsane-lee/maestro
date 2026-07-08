import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, type NotificationItem } from '../api/client'
import LoadingOverlay from './LoadingOverlay'
import EmptyState from './EmptyState'
import { usePolling } from '../lib/usePolling'

// 알림함 — 작업(스냅샷·뉴스·채팅·메모리북 등)별 알림 로그. 카테고리 필터 + 읽음/삭제.
const CAT_META: Record<string, { label: string; icon: string; color: string }> = {
  snapshot: { label: '스냅샷', icon: '📸', color: '#22d3ee' },
  news: { label: '뉴스', icon: '📰', color: '#60a5fa' },
  breaking: { label: '속보', icon: '🚨', color: '#ef4444' },
  chat: { label: '채팅', icon: '💬', color: '#a78bfa' },
  memorybook: { label: '메모리북', icon: '🧠', color: '#34d399' },
  schedule: { label: '예약', icon: '⏰', color: '#fbbf24' },
}

function fmtTs(ts: number) {
  return new Date(ts * 1000).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

export default function AlertLog() {
  const [items, setItems] = useState<NotificationItem[]>([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState('')

  const load = useCallback(() => {
    api.getNotifications(filter, 200).then((r) => setItems(r.items)).catch(() => {}).finally(() => setLoading(false))
  }, [filter])
  // 필터(카테고리) 변경 즉시 재조회 — usePolling은 30초 주기만 담당하므로 별도 트리거 필요
  useEffect(() => { load() }, [load])
  usePolling(load, 30_000)

  const markAll = async () => { await api.markNotificationsRead(); load() }
  const remove = (id: number) => { setItems((p) => p.filter((n) => n.id !== id)); api.deleteNotification(id).catch(load) }

  const cats = useMemo(() => Object.keys(CAT_META), [])

  if (loading) return <LoadingOverlay label="알림을 불러오는 중…" />

  return (
    <div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 14 }}>
        <button onClick={() => setFilter('')} style={chip(filter === '')}>전체</button>
        {cats.map((c) => (
          <button key={c} onClick={() => setFilter(c)} style={chip(filter === c)}>
            {CAT_META[c].icon} {CAT_META[c].label}
          </button>
        ))}
        <button onClick={markAll} style={{ marginLeft: 'auto', padding: '5px 12px', fontSize: 12, cursor: 'pointer', borderRadius: 7, background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)' }}>모두 읽음</button>
      </div>

      {items.length === 0 ? (
        <div className="section-card"><EmptyState icon="🔔" message="알림이 없습니다." hint="스냅샷·뉴스·채팅·메모리북 작업이 완료되면 여기에 쌓입니다." /></div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {items.map((n) => {
            const m = CAT_META[n.category] ?? { label: n.category, icon: '•', color: 'var(--txt-muted)' }
            return (
              <div key={n.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '11px 14px', borderRadius: 9, background: 'var(--bg-card)', border: '1px solid var(--border)', borderLeft: `3px solid ${m.color}`, opacity: n.read ? 0.6 : 1 }}>
                <span style={{ fontSize: 16, flexShrink: 0 }}>{m.icon}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--txt)' }}>{n.title}</span>
                    {!n.read && <span style={{ width: 6, height: 6, borderRadius: 4, background: m.color }} />}
                    <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--txt-dim)', flexShrink: 0 }}>{fmtTs(n.created_at)}</span>
                  </div>
                  {n.message && <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginTop: 3, lineHeight: 1.45 }}>{n.message}</div>}
                </div>
                <button onClick={() => remove(n.id)} title="삭제" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--txt-dim)', fontSize: 12, flexShrink: 0 }}>✕</button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

const chip = (active: boolean) => ({
  padding: '5px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer', borderRadius: 999,
  border: `1px solid ${active ? 'transparent' : 'var(--border)'}`,
  background: active ? 'linear-gradient(135deg, var(--accent), var(--accent-p))' : 'var(--bg-card)',
  color: active ? '#fff' : 'var(--txt-muted)',
} as const)
