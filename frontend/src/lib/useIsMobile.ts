import { useEffect, useState } from 'react'

// 모바일(폰·태블릿 세로) 판별 — 앱 셸이 PC와 다른 구성(오버레이 네비·간소 헤더)으로
// 분기하는 기준. 768px = iPad 세로까지 모바일 취급, iPad 가로(1024+)는 PC 구성.
const MOBILE_QUERY = '(max-width: 768px)'

export function isMobileNow(): boolean {
  return typeof window !== 'undefined' && window.matchMedia(MOBILE_QUERY).matches
}

// 뷰포트 변화(회전·리사이즈)에 반응하는 훅 — CSS 미디어쿼리와 같은 기준을 공유해
// JS 분기(Drawer 모드)와 CSS 분기(레이아웃)가 어긋나지 않는다.
export function useIsMobile(): boolean {
  const [mobile, setMobile] = useState(isMobileNow)
  useEffect(() => {
    const mq = window.matchMedia(MOBILE_QUERY)
    const onChange = (e: MediaQueryListEvent) => setMobile(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return mobile
}
