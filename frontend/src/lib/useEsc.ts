import { useEffect } from 'react'

// 팝업/모달이 열려 있을 때 ESC로 닫기. active일 때만 리스너 등록.
export function useEsc(active: boolean, onClose: () => void): void {
  useEffect(() => {
    if (!active) return
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [active, onClose])
}
