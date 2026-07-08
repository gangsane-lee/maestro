import { useEffect } from 'react'

// 창 크기를 화면의 90%~100%(전체화면) 범위로 제한.
// Edge 앱 모드 창은 OS가 임의 크기로 리사이즈를 허용하므로, 사용자가 90% 미만으로
// 줄이면 리사이즈가 끝난 직후(디바운스) 90%로 되돌린다. 최대치는 화면 크기(100%)가
// 자연 상한이라 별도 제한 불필요. window.resizeTo가 차단된 환경에선 안전하게 무시.
const MIN_RATIO = 0.9
const SETTLE_MS = 260

export function useWindowSizeGuard() {
  useEffect(() => {
    // 터치 기기(폰·태블릿)에선 브라우저 창 크기를 앱이 제어할 수 없고,
    // 주소창 개폐로 resize가 수시로 발생하므로 가드 자체를 걸지 않는다.
    if (window.matchMedia('(pointer: coarse)').matches) return

    let timer: number | undefined

    const clampUp = () => {
      const availW = window.screen?.availWidth ?? window.innerWidth
      const availH = window.screen?.availHeight ?? window.innerHeight
      const minW = Math.round(availW * MIN_RATIO)
      const minH = Math.round(availH * MIN_RATIO)
      // outerWidth/Height는 창 테두리 포함 실제 창 크기
      const w = window.outerWidth
      const h = window.outerHeight
      const needW = w < minW
      const needH = h < minH
      if (!needW && !needH) return
      const targetW = Math.min(availW, needW ? minW : w)
      const targetH = Math.min(availH, needH ? minH : h)
      try {
        window.resizeTo(targetW, targetH)
        // 화면 밖으로 밀려나지 않게 위치 보정(되돌린 크기가 커졌을 수 있음)
        // availLeft/availTop은 비표준 — 없으면 0으로 폴백
        const scr = window.screen as Screen & { availLeft?: number; availTop?: number }
        const maxX = (scr.availLeft ?? 0) + availW - targetW
        const maxY = (scr.availTop ?? 0) + availH - targetH
        if (window.screenX > maxX || window.screenY > maxY) {
          window.moveTo(Math.max(0, Math.min(window.screenX, maxX)), Math.max(0, Math.min(window.screenY, maxY)))
        }
      } catch {
        /* resizeTo 차단 환경 — 무시 */
      }
    }

    const onResize = () => {
      if (timer) clearTimeout(timer)
      timer = window.setTimeout(clampUp, SETTLE_MS)
    }

    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      if (timer) clearTimeout(timer)
    }
  }, [])
}
