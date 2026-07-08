import { useEffect, useRef, useState } from 'react'

// 헤더 팝오버(테마/밝기·캘린더 등)를 알림창처럼: 서서히 등장 + 영역 밖 클릭/ESC 시 서서히 닫힘.
// wrapRef가 감싼 영역(트리거+패널) 밖을 클릭하면 페이드아웃. z-index에 의존하지 않음.
export function usePopover<T extends HTMLElement = HTMLDivElement>() {
  const [open, setOpen] = useState(false)
  const [closing, setClosing] = useState(false)
  const wrapRef = useRef<T>(null)

  const requestClose = () => { setClosing(true); window.setTimeout(() => { setOpen(false); setClosing(false) }, 220) }
  const openPop = () => { setClosing(false); setOpen(true) }
  const toggle = () => { if (open) requestClose(); else openPop() }

  useEffect(() => {
    if (!open || closing) return
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node | null
      if (wrapRef.current && t && !wrapRef.current.contains(t)) requestClose()
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') requestClose() }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open, closing])

  return { open, closing, wrapRef, toggle, openPop, requestClose }
}
