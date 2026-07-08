import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, type NotificationItem } from '../api/client'

// 전역 알림 — 주기 폴링으로 신규 알림을 감지해 (1) 우측 상단 종 배지/패널, (2) 우하단 토스트로 표시.
export interface ToastData { key: number; id: number; title: string; message: string; category: string }

interface NotificationsCtx {
  items: NotificationItem[]
  recent2d: NotificationItem[]   // 최근 2일 (종 패널용)
  unread: number                 // 최근 2일 미읽음 수 (배지)
  refresh: () => void
  markAllRead: () => Promise<void>
  markRead: (id: number) => Promise<void>   // 단건 읽음 처리
  toasts: ToastData[]
  removeToast: (key: number) => void
}

const Ctx = createContext<NotificationsCtx>({
  items: [], recent2d: [], unread: 0, refresh: () => {}, markAllRead: async () => {}, markRead: async () => {}, toasts: [], removeToast: () => {},
})

export const useNotifications = () => useContext(Ctx)

const TWO_DAYS = 2 * 86400
const POLL_MS = 15_000

export function NotificationsProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<NotificationItem[]>([])
  const [toasts, setToasts] = useState<ToastData[]>([])
  const seenMax = useRef(-1)       // 마지막으로 본 알림 id 최댓값
  const inited = useRef(false)     // 첫 로드는 토스트 띄우지 않음(기존 알림 폭주 방지)
  const toastKey = useRef(1)

  const refresh = useCallback(() => {
    api.getNotifications('', 100).then((r) => {
      setItems(r.items)
      const maxId = r.items.reduce((m, n) => (n.id > m ? n.id : m), -1)
      if (inited.current) {
        const fresh = r.items.filter((n) => n.id > seenMax.current).sort((a, b) => a.id - b.id)
        if (fresh.length) {
          // 오래된→새 순으로 append → column-reverse 컨테이너에서 새 알림이 위에 누적된다.
          setToasts((p) => [...p, ...fresh.slice(-5).map((n) => ({
            key: toastKey.current++, id: n.id, title: n.title, message: n.message, category: n.category,
          }))].slice(-6))
        }
      }
      if (maxId > seenMax.current) seenMax.current = maxId
      inited.current = true  // 목록 fetch 완료 시점에만 — 첫 로드 토스트 억제 유지
    }).catch(() => { /* 폴링 실패는 조용히 */ })
  }, [])

  // 주기 폴링은 경량 unread-count로 변화만 감지하고, 달라졌을 때만 전체 목록을
  // 받는다 — 15초×알림 100건 JSON이 앱에서 가장 잦은 대형 요청이던 것을 제거.
  // (서버 count는 전체 기간 기준이라 배지 값으로는 안 쓰고 변화 트리거로만 사용)
  const lastCount = useRef(-1)
  const poll = useCallback(() => {
    api.getUnreadCount().then((r) => {
      if (r.count !== lastCount.current) {
        lastCount.current = r.count
        refresh()
      }
    }).catch(() => { /* 폴링 실패는 조용히 */ })
  }, [refresh])

  useEffect(() => {
    refresh()  // 초기 마운트는 무조건 전체 목록 1회 (종 패널 데이터 확보)
    const id = setInterval(() => { if (!document.hidden) poll() }, POLL_MS)
    const onVisible = () => { if (!document.hidden) poll() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refresh, poll])

  const removeToast = useCallback((key: number) => setToasts((p) => p.filter((t) => t.key !== key)), [])
  const markAllRead = useCallback(async () => {
    try { await api.markNotificationsRead() } catch { /* noop */ }
    refresh()
  }, [refresh])

  // 단건 읽음 — 즉시 로컬 반영(낙관적) 후 서버 반영, 실패 시 재동기화
  const markRead = useCallback(async (id: number) => {
    setItems((p) => p.map((n) => (n.id === id ? { ...n, read: true } : n)))
    try { await api.markNotificationsRead([id]) } catch { refresh() }
  }, [refresh])

  const nowSec = Date.now() / 1000
  const recent2d = items.filter((n) => n.created_at >= nowSec - TWO_DAYS)
  const unread = recent2d.filter((n) => !n.read).length

  return (
    <Ctx.Provider value={{ items, recent2d, unread, refresh, markAllRead, markRead, toasts, removeToast }}>
      {children}
    </Ctx.Provider>
  )
}
