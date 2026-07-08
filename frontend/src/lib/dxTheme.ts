// DevExtreme 위젯(달력·팝업·표·입력 등) 라이트/다크 런타임 전환.
// 두 테마 CSS를 public/dx/에서 별도 <link>로 로드하고 테마별로 disabled 토글한다.
// (Vite 번들은 모든 CSS를 한 파일로 합쳐 themes.current()의 스타일시트 전환이 깨지므로
//  public 정적 파일 + <link> disabled 토글로 처리 — prod/dev 모두 안정적.)
import dxThemes from 'devextreme/ui/themes'

type Mode = 'light' | 'dark'

const LINKS: Record<Mode, { id: string; href: string; name: string }> = {
  light: { id: 'dx-theme-light', href: '/dx/dx.fluent.blue.light.compact.css', name: 'fluent.blue.light.compact' },
  dark: { id: 'dx-theme-dark', href: '/dx/dx.fluent.blue.dark.compact.css', name: 'fluent.blue.dark.compact' },
}

function ensureLink(cfg: { id: string; href: string }): HTMLLinkElement {
  let el = document.getElementById(cfg.id) as HTMLLinkElement | null
  if (!el) {
    el = document.createElement('link')
    el.id = cfg.id
    el.rel = 'stylesheet'
    el.href = cfg.href
    document.head.appendChild(el)
  }
  return el
}

export function applyDxTheme(mode: Mode): void {
  const other: Mode = mode === 'light' ? 'dark' : 'light'
  // 비활성 테마 link는 미리 만들지 않는다 — 만들면 사용 안 할 745KB CSS를 다운로드.
  // (index.html이 저장된 테마 한 벌만 주입, 반대 테마는 여기서 첫 전환 때 생성)
  const otherEl = document.getElementById(LINKS[other].id) as HTMLLinkElement | null
  const hadActive = !!document.getElementById(LINKS[mode].id)
  const active = ensureLink(LINKS[mode])
  active.disabled = false
  const disableOther = () => { if (otherEl) otherEl.disabled = true }
  if (hadActive) {
    disableOther()
  } else {
    // 새 테마 CSS 로드 완료 후에 이전 테마를 꺼서 전환 중 무스타일 구간 방지
    active.onload = disableOther
    active.onerror = disableOther
  }
  // DevExtreme JS 측 테마명도 동기화(위젯 루트 클래스·차트 기본값 일관성). best-effort.
  // 시각 전환은 위 <link> disabled 토글이 보장하므로 여기 실패는 무해.
  try {
    const name = LINKS[mode].name
    if (dxThemes.current() !== name) dxThemes.current(name)
  } catch { /* noop */ }
}
