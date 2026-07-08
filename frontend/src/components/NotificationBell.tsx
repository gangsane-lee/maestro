import { useState, useRef, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useNotifications } from '../contexts/notifications'
import { BellIcon } from './icons'
import { useEsc } from '../lib/useEsc'

// 우측 상단 종 — 최근 2일 알림 패널 + '알림 상세보기'로 히스토리 알림함 딥링크.
const CAT: Record<string, { icon: string; color: string }> = {
  snapshot: { icon: '📸', color: '#22d3ee' },
  news: { icon: '📰', color: '#60a5fa' },
  breaking: { icon: '🚨', color: '#ef4444' },
  chat: { icon: '💬', color: '#a78bfa' },
  memorybook: { icon: '🧠', color: '#34d399' },
  schedule: { icon: '⏰', color: '#fbbf24' },
}
const fmtTs = (ts: number) => new Date(ts * 1000).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })

export default function NotificationBell() {
  const { recent2d, unread, refresh, markAllRead, markRead } = useNotifications()
  const [open, setOpen] = useState(false)
  const [closing, setClosing] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  // 외부 클릭/ESC 시 서서히 사라지게 — 페이드아웃 애니메이션(0.26s) 후 언마운트
  const requestClose = () => { setClosing(true); setTimeout(() => { setOpen(false); setClosing(false) }, 260) }
  useEsc(open, requestClose)
  // 패널 영역 밖(헤더 포함 어디든) 클릭 시 닫기 — z-index에 의존하지 않는 document 레벨 감지
  useEffect(() => {
    if (!open || closing) return
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) requestClose()
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open, closing])
  const navigate = useNavigate()

  // 열어도 자동 읽음 처리하지 않음 — 배지가 '안 읽은 알림 수'를 계속 보여주도록.
  // 읽음은 '모두 읽음' 버튼으로 명시 처리.
  // 패널을 여는 순간 강제 전체 갱신 — 폴링이 count 변화 감지 방식이라
  // count 무변화로 낡을 수 있는 목록(삭제·2일 경계 통과)을 이때 맞춘다.
  const toggle = () => { if (open) requestClose(); else { refresh(); setOpen(true) } }
  const goDetail = () => { setOpen(false); setClosing(false); navigate('/history', { state: { tab: 'alerts' } }) }

  return (
    <div ref={wrapRef} style={{ position: 'relative' }}>
      <button onClick={toggle} title="알림" aria-label="알림" className="icon-btn"
        style={{ position: 'relative' }}>
        <BellIcon />
        {unread > 0 && (
          <span style={{
            position: 'absolute', top: -3, right: -3, minWidth: 16, height: 16, padding: '0 4px',
            borderRadius: 999, background: '#ef4444', color: '#fff', fontSize: 10, fontWeight: 800,
            display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1,
            boxShadow: '0 0 0 2px var(--bg-surface)',
          }}>{unread > 99 ? '99+' : unread}</span>
        )}
      </button>

      {open && (
        <div className={`bell-panel${closing ? ' closing' : ''}`} style={{
            position: 'absolute', right: 0, top: 'calc(100% + 8px)', width: 360, maxHeight: 480, zIndex: 1401,
            display: 'flex', flexDirection: 'column', background: 'var(--bg-surface)',
            border: '1px solid var(--border)', borderRadius: 12, boxShadow: '0 16px 44px rgba(0,0,0,0.4)', overflow: 'hidden',
          }}>
            <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 14, fontWeight: 800, color: 'var(--txt)' }}><BellIcon size={15} /> 알림</span>
              <span style={{ fontSize: 11, color: 'var(--txt-dim)' }}>최근 2일{unread > 0 ? ` · 안읽음 ${unread}` : ''}</span>
              {unread > 0 && <button onClick={() => markAllRead()} style={{ marginLeft: 'auto', padding: '4px 10px', fontSize: 11, fontWeight: 700, cursor: 'pointer', borderRadius: 7, background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)' }}>모두 읽음</button>}
            </div>

            <div style={{ flex: 1, overflowY: 'auto', maxHeight: 380 }}>
              {recent2d.length === 0 ? (
                <div style={{ padding: '32px 16px', textAlign: 'center', color: 'var(--txt-muted)', fontSize: 12.5 }}>
                  최근 2일 알림이 없습니다.
                </div>
              ) : (
                recent2d.map((n) => {
                  const m = CAT[n.category] ?? { icon: '•', color: 'var(--txt-muted)' }
                  return (
                    <div key={n.id}
                      onClick={() => { if (!n.read) markRead(n.id) }}
                      title={n.read ? undefined : '클릭하여 읽음 처리'}
                      style={{ display: 'flex', gap: 10, padding: '10px 14px', borderBottom: '1px solid var(--border)', borderLeft: `3px solid ${m.color}`,
                      cursor: n.read ? 'default' : 'pointer',
                      opacity: n.read ? 0.6 : 1,
                      background: n.read ? 'transparent' : 'color-mix(in srgb, var(--accent) 10%, transparent)' }}>
                      <span style={{ fontSize: 15, flexShrink: 0 }}>{m.icon}</span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          {!n.read && <span style={{ width: 6, height: 6, borderRadius: 3, background: m.color, flexShrink: 0 }} />}
                          <span style={{ fontSize: 12.5, fontWeight: n.read ? 600 : 800, color: 'var(--txt)' }}>{n.title}</span>
                          <span style={{ marginLeft: 'auto', fontSize: 10.5, color: 'var(--txt-dim)', flexShrink: 0 }}>{fmtTs(n.created_at)}</span>
                        </div>
                        {n.message && <div style={{ fontSize: 11.5, color: 'var(--txt-muted)', marginTop: 2, lineHeight: 1.4 }}>{n.message}</div>}
                      </div>
                    </div>
                  )
                })
              )}
            </div>

            <button onClick={goDetail} style={{
              padding: '11px 16px', borderTop: '1px solid var(--border)', background: 'var(--bg-card)', cursor: 'pointer',
              border: 'none', color: 'var(--accent-p)', fontSize: 12.5, fontWeight: 700, textAlign: 'center',
            }}>알림 상세보기 →</button>
        </div>
      )}
    </div>
  )
}
