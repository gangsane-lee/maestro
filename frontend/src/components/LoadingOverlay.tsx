import { useEffect, useState, type CSSProperties } from 'react'

/**
 * 통일 로딩 UI — 탭 이동·데이터 호출 시 공통으로 사용.
 * - `delayMs`(기본 200ms) 이후에도 로딩 중일 때만 나타나 빠른 로드 시 깜빡임 방지.
 * - `cover`(기본): 콘텐츠 영역 중앙에 글래스 카드 스피너.
 * - `overlay`: 기존 콘텐츠 위를 반투명+블러로 덮어 뒤를 블락(새로고침/부분 갱신용).
 *   부모에 position:relative 필요.
 */
export default function LoadingOverlay({
  label = '불러오는 중…',
  delayMs = 200,
  cover = true,
  overlay = false,
}: {
  label?: string
  delayMs?: number
  cover?: boolean
  overlay?: boolean
}) {
  const [show, setShow] = useState(delayMs <= 0)
  useEffect(() => {
    if (delayMs <= 0) return
    const id = setTimeout(() => setShow(true), delayMs)
    return () => clearTimeout(id)
  }, [delayMs])
  if (!show) return null

  const wrap: CSSProperties = overlay
    ? {
        position: 'absolute', inset: 0, zIndex: 30,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: 'color-mix(in srgb, var(--bg-base) 52%, transparent)',
        backdropFilter: 'blur(3px)', WebkitBackdropFilter: 'blur(3px)',
      }
    : cover
      // 페이지 교체형 로딩 — 항상 화면 정중앙(뷰포트 고정)으로 통일. 클릭은 통과(내비 유지).
      ? { position: 'fixed', inset: 0, zIndex: 50, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }
      : { display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '40px 0' }

  return (
    <div style={wrap} role="status" aria-live="polite" aria-busy="true">
      <div className="maestro-loading-card">
        <div className="maestro-spinner" aria-hidden="true" />
        <span className="maestro-loading-label">{label}</span>
      </div>
    </div>
  )
}
