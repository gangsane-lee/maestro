import { useState, type ReactNode } from 'react'
import { api } from '../api/client'

// 앱 진입 게이트 — 로그인 전에는 중앙 ID/PW 창만 표시.
// 인증 상태는 sessionStorage에 저장: 새로고침(Ctrl+R)은 유지, 창을 닫으면 해제 → 재실행 시 재로그인.

const AUTH_KEY = 'maestro_auth_user'
// 로그인/프로필 변경 시 발행 — 헤더 닉네임·계정 메뉴가 구독해 즉시 갱신
export const AUTH_CHANGED_EVENT = 'maestro-auth-changed'

export interface AuthUser { id?: number; username: string; nickname?: string; is_admin: boolean }

export function getAuthUser(): AuthUser | null {
  try { const r = sessionStorage.getItem(AUTH_KEY); return r ? (JSON.parse(r) as AuthUser) : null } catch { return null }
}
export function setAuthUser(u: AuthUser): void {
  try { sessionStorage.setItem(AUTH_KEY, JSON.stringify(u)) } catch { /* ignore */ }
  window.dispatchEvent(new Event(AUTH_CHANGED_EVENT))
}
export function clearAuth() { try { sessionStorage.removeItem(AUTH_KEY) } catch { /* ignore */ } }

export default function LoginGate({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(() => getAuthUser())
  const [id, setId] = useState('')
  const [pw, setPw] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    if (!id || !pw || busy) return
    setBusy(true); setErr(null)
    try {
      const r = await api.login(id.trim(), pw)
      // is_admin은 엄격 boolean으로 정규화 — 진릿값 오염 시 권한 필터가 무력화된다
      const u: AuthUser = { id: r.id, username: r.username, nickname: r.nickname || '', is_admin: r.is_admin === true }
      setAuthUser(u)
      setUser(u)
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ''))
      setPw('')
    } finally { setBusy(false) }
  }

  if (user) return <>{children}</>

  return (
    <div className="login-backdrop">
      <div className="login-aurora" />
      <div className="login-card">
        <div className="login-logo">⚡ MAESTRO</div>
        <div className="login-sub">멀티 에이전트 운영 시스템</div>
        <input className="login-input" placeholder="ID" autoFocus value={id}
          onChange={(e) => { setId(e.target.value); setErr(null) }}
          onKeyDown={(e) => { if (e.key === 'Enter') submit() }} />
        <input className="login-input" type="password" placeholder="비밀번호" value={pw}
          onChange={(e) => { setPw(e.target.value); setErr(null) }}
          onKeyDown={(e) => { if (e.key === 'Enter') submit() }} />
        {err && <div className="login-err">{err}</div>}
        <button className="login-btn" onClick={submit} disabled={busy || !id || !pw}>
          {busy ? '확인 중…' : '로그인'}
        </button>
      </div>
    </div>
  )
}
