// 좌측 내비게이션 탭 순서·표시 설정 (ADMIN에서 편집, localStorage 저장).
// App은 resolvedNav()로 렌더하고 NAV_CHANGED_EVENT로 실시간 갱신한다.
// 계정 권한: 관리자(is_admin, 기본 sa)는 전체 탭 + ADMIN, 나머지 계정은
// 대시보드·뉴스룸·경제 캘린더만 접근(RESTRICTED_ALLOWED).

import { getAuthUser } from '../components/LoginGate'

export interface NavItem { id: string; text: string; icon: string; locked?: boolean }

// 제한 계정(관리자 아님)이 접근할 수 있는 탭
export const RESTRICTED_ALLOWED = ['/', '/news-feed', '/calendar']

export function isAdminUser(): boolean {
  return getAuthUser()?.is_admin === true
}

// 라우트 가드용 — 현재 로그인 계정이 해당 경로에 접근 가능한가
export function canAccessPath(path: string): boolean {
  if (isAdminUser()) return true
  return RESTRICTED_ALLOWED.includes(path)
}

// 마스터 정의 (단일 출처). locked=항상 표시(대시보드·ADMIN은 접근 보장).
export const NAV_MASTER: NavItem[] = [
  { id: '/',          text: '대시보드',   icon: 'home',        locked: true },
  { id: '/mission',   text: '채팅',       icon: 'comment' },
  { id: '/schedules', text: '예약 미션',  icon: 'event' },
  { id: '/news',      text: '뉴스 브리핑', icon: 'doc' },
  { id: '/news-feed', text: '뉴스룸',      icon: 'message' },
  { id: '/calendar',  text: '경제 캘린더', icon: 'event' },
  { id: '/portfolio', text: '증권',       icon: 'chart' },
  { id: '/assets',    text: '자산',       icon: 'card' },
  { id: '/memory',    text: '메모리북',   icon: 'bookmark' },
  { id: '/history',   text: '히스토리',   icon: 'clock' },
  { id: '/agents',    text: '에이전트',   icon: 'group' },
  { id: '/usage',     text: '비용 현황',  icon: 'money' },
  { id: '/admin',     text: 'ADMIN',      icon: 'preferences', locked: true },
]

const KEY = 'maestro_nav_config'
export const NAV_CHANGED_EVENT = 'maestro-nav-changed'

export interface NavConfig { order: string[]; disabled: string[] }

export function loadNavConfig(): NavConfig {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const c = JSON.parse(raw) as Partial<NavConfig>
      return {
        order: Array.isArray(c.order) ? c.order : [],
        disabled: Array.isArray(c.disabled) ? c.disabled : [],
      }
    }
  } catch { /* ignore */ }
  return { order: [], disabled: [] }
}

export function saveNavConfig(cfg: NavConfig): void {
  localStorage.setItem(KEY, JSON.stringify(cfg))
  window.dispatchEvent(new Event(NAV_CHANGED_EVENT))
}

// config 순서 우선 + 마스터의 새 항목은 마스터 기준 '앞 항목 바로 뒤'에 삽입
// (전체 목록, disabled 포함). 뒤에 붙이면 저장된 순서가 있는 사용자에게 새 탭이
// 항상 맨 끝으로 밀려 의도한 위치(예: 경제 캘린더=뉴스룸 다음)가 무시된다.
function orderApply(): NavItem[] {
  const cfg = loadNavConfig()
  const byId = new Map(NAV_MASTER.map((n) => [n.id, n]))
  const out: NavItem[] = []
  for (const id of cfg.order) {
    const n = byId.get(id)
    if (n) { out.push(n); byId.delete(id) }
  }
  for (let mi = 0; mi < NAV_MASTER.length; mi++) {
    const n = NAV_MASTER[mi]
    if (!byId.has(n.id)) continue
    let insertAt = 0
    for (let i = mi - 1; i >= 0; i--) {
      const idx = out.findIndex((o) => o.id === NAV_MASTER[i].id)
      if (idx >= 0) { insertAt = idx + 1; break }
    }
    out.splice(insertAt, 0, n)
    byId.delete(n.id)
  }
  return out
}

// App 렌더용 — 계정 권한 필터 + 순서 적용 + 비활성 제외(locked는 항상 포함).
// 관리자: 전체 탭 + ADMIN 항상 표시 (구 F12 3연타 reveal 방식은 계정 권한으로 대체).
// 제한 계정: RESTRICTED_ALLOWED(대시보드·뉴스룸·경제 캘린더)만.
export function resolvedNav(): NavItem[] {
  const cfg = loadNavConfig()
  const admin = isAdminUser()
  return orderApply().filter((n) => {
    if (!admin) return RESTRICTED_ALLOWED.includes(n.id)
    if (n.id === '/admin') return true
    return n.locked || !cfg.disabled.includes(n.id)
  })
}

// ADMIN 편집용 — 순서 적용된 전체 마스터(비활성 포함)
export function orderedMaster(): NavItem[] {
  return orderApply()
}
