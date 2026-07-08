import { useEffect, useRef } from 'react'

// 마운트 시 1회 즉시 실행 + intervalMs마다 반복, 언마운트 시 정리.
// fn을 ref에 보관해 항상 최신 클로저를 호출 → deps 누락으로 인한 stale 호출 방지.
// (페이지마다 반복되던 useEffect+setInterval+clearInterval 보일러플레이트를 대체)
//
// 탭이 백그라운드(document.hidden)일 땐 주기 실행을 건너뛴다 — 아무도 안 보는
// 화면을 위해 API를 계속 때리지 않는다(모바일 배터리·데이터). 다시 보이는 순간
// 마지막 실행 후 intervalMs가 지났으면 즉시 1회 실행해 복귀 직후 신선도를 회복한다.
// (경과 시간 가드가 없으면 탭 전환 반복 시 과호출이 된다)
export function usePolling(fn: () => void, intervalMs: number, enabled = true) {
  const saved = useRef(fn)
  saved.current = fn
  const lastRun = useRef(0)
  useEffect(() => {
    if (!enabled) return
    const run = () => {
      lastRun.current = Date.now()
      saved.current()
    }
    run() // 마운트/enabled 전환 시 1회 즉시 실행은 hidden과 무관하게 유지 (기존 동작)
    const id = setInterval(() => {
      if (document.hidden) return
      run()
    }, intervalMs)
    const onVisible = () => {
      if (!document.hidden && Date.now() - lastRun.current >= intervalMs) run()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [intervalMs, enabled])
}
