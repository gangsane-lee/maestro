import { useEffect, useState, type CSSProperties } from 'react'
import { api } from '../api/client'
import { useEsc } from '../lib/useEsc'
import { usePopover } from '../lib/usePopover'
import { AUTH_CHANGED_EVENT, clearAuth, getAuthUser, setAuthUser, type AuthUser } from './LoginGate'

// 헤더 우상단 계정 메뉴 — 아바타/닉네임 버튼 → 팝오버(계정 정보 · 닉네임 · 비밀번호 재설정 · 로그아웃).
// 프로필 변경 시 USERS_CHANGED_EVENT를 발행해 ADMIN 유저 관리 그리드가 실시간 동기화된다.

export const USERS_CHANGED_EVENT = 'maestro-users-changed'

const INPUT: CSSProperties = {
  width: '100%', background: 'var(--bg-card)', color: 'var(--txt)',
  border: '1px solid var(--border)', borderRadius: 8, padding: '8px 11px', fontSize: 12.5,
}
const LABEL: CSSProperties = { fontSize: 11, fontWeight: 700, color: 'var(--txt-muted)', marginBottom: 5 }

function PersonIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="8" r="4" fill="currentColor" />
      <path d="M4 20c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" fill="none" />
    </svg>
  )
}

// 비밀번호 재설정 확인 팝업 — 계정 팝오버의 [비밀번호 재설정] 버튼으로 열림.
// 현재/새/확인 입력 후 [설정]으로 확정, [취소]/ESC/바깥 클릭으로 닫기.
function PasswordResetModal({ username, onClose }: { username: string; onClose: () => void }) {
  useEsc(true, onClose)
  const [curPw, setCurPw] = useState('')
  const [newPw, setNewPw] = useState('')
  const [confirmPw, setConfirmPw] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  const submit = async () => {
    if (busy || done) return
    setError(null)
    if (newPw.length < 4) { setError('새 비밀번호는 4자 이상이어야 합니다.'); return }
    if (newPw !== confirmPw) { setError('새 비밀번호 확인이 일치하지 않습니다.'); return }
    setBusy(true)
    try {
      await api.updateProfile({ username, current_password: curPw, new_password: newPw })
      window.dispatchEvent(new Event(USERS_CHANGED_EVENT))  // ADMIN 유저 관리 실시간 갱신
      setDone(true)
    } catch (e) {
      setError(String(e).replace(/^Error:\s*/, ''))
    } finally { setBusy(false) }
  }

  return (
    <div onMouseDown={onClose} style={{ position: 'fixed', inset: 0, zIndex: 1400, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div onMouseDown={(e) => e.stopPropagation()} className="fade-pop" style={{
        width: 'min(360px, 92vw)', background: 'var(--bg-surface)', border: '1px solid var(--border)',
        borderRadius: 14, boxShadow: '0 24px 60px rgba(0,0,0,0.45)', overflow: 'hidden',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
          <span style={{ fontSize: 14.5, fontWeight: 800, color: 'var(--txt)' }}>🔑 비밀번호 재설정</span>
          <span style={{ fontSize: 11.5, color: 'var(--txt-muted)' }}>@{username}</span>
          <button onClick={onClose} aria-label="닫기" style={{ marginLeft: 'auto', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--txt-muted)', fontSize: 17 }}>✕</button>
        </div>

        <div style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          {done ? (
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--success)', padding: '10px 0', textAlign: 'center' }}>
              ✓ 비밀번호가 재설정되었습니다.<br />
              <span style={{ fontSize: 11.5, fontWeight: 400, color: 'var(--txt-muted)' }}>다음 로그인부터 새 비밀번호가 적용됩니다.</span>
            </div>
          ) : (
            <>
              <input style={INPUT} type="password" autoFocus placeholder="현재 비밀번호" value={curPw}
                onChange={(e) => { setCurPw(e.target.value); setError(null) }} />
              <input style={INPUT} type="password" placeholder="새 비밀번호 (4자 이상)" value={newPw}
                onChange={(e) => { setNewPw(e.target.value); setError(null) }} />
              <input style={INPUT} type="password" placeholder="새 비밀번호 확인" value={confirmPw}
                onChange={(e) => { setConfirmPw(e.target.value); setError(null) }}
                onKeyDown={(e) => { if (e.key === 'Enter') submit() }} />
              {error && <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--error)' }}>{error}</div>}
            </>
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 18px', borderTop: '1px solid var(--border)' }}>
          {done ? (
            <button onClick={onClose}
              style={{ padding: '8px 22px', fontSize: 12.5, fontWeight: 800, cursor: 'pointer', borderRadius: 9, border: '1px solid transparent', background: 'linear-gradient(135deg, var(--accent), var(--accent-p))', color: '#fff' }}>
              확인
            </button>
          ) : (
            <>
              <button onClick={onClose}
                style={{ padding: '8px 18px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', borderRadius: 9, background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)' }}>
                취소
              </button>
              <button onClick={submit} disabled={busy || !curPw || !newPw || !confirmPw}
                style={{
                  padding: '8px 22px', fontSize: 12.5, fontWeight: 800, cursor: 'pointer', borderRadius: 9,
                  border: '1px solid transparent', background: 'linear-gradient(135deg, var(--accent), var(--accent-p))', color: '#fff',
                  opacity: busy || !curPw || !newPw || !confirmPw ? 0.45 : 1,
                }}>
                {busy ? '설정 중…' : '설정'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function Avatar({ user, size = 34 }: { user: AuthUser | null; size?: number }) {
  const ch = (user?.nickname || user?.username || '?').trim().charAt(0).toUpperCase()
  return (
    <span style={{
      width: size, height: size, borderRadius: '50%', flexShrink: 0,
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      background: 'linear-gradient(135deg, var(--accent), var(--accent-p))',
      color: '#fff', fontSize: size * 0.44, fontWeight: 800, userSelect: 'none',
    }}>{ch}</span>
  )
}

export default function UserMenu() {
  const [user, setUser] = useState<AuthUser | null>(() => getAuthUser())
  const { open, closing, wrapRef, toggle, requestClose } = usePopover<HTMLDivElement>()

  // 닉네임 편집
  const [nick, setNick] = useState(user?.nickname ?? '')
  const [nickBusy, setNickBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  // 비밀번호 재설정 — 별도 확인 팝업(설정/취소)으로 진행
  const [pwModal, setPwModal] = useState(false)

  useEffect(() => {
    const h = () => { const u = getAuthUser(); setUser(u); setNick(u?.nickname ?? '') }
    window.addEventListener(AUTH_CHANGED_EVENT, h)
    return () => window.removeEventListener(AUTH_CHANGED_EVENT, h)
  }, [])

  if (!user) return null
  const display = user.nickname || user.username

  const saveNickname = async () => {
    if (nickBusy) return
    setNickBusy(true); setMsg(null)
    try {
      const r = await api.updateProfile({ username: user.username, nickname: nick.trim() })
      setAuthUser({ ...user, nickname: r.nickname })
      window.dispatchEvent(new Event(USERS_CHANGED_EVENT))  // ADMIN 유저 관리 실시간 갱신
      setMsg({ ok: true, text: '닉네임이 변경되었습니다.' })
    } catch (e) {
      setMsg({ ok: false, text: String(e).replace(/^Error:\s*/, '') })
    } finally { setNickBusy(false) }
  }

  const logout = () => {
    requestClose()
    clearAuth()
    window.location.href = '/'  // LoginGate로 복귀 (전체 상태 초기화)
  }

  return (
    <div ref={wrapRef} style={{ position: 'relative' }}>
      {/* 헤더 버튼 — 아바타 + 닉네임 (사람 아이콘) */}
      <button onClick={toggle} title="계정 메뉴"
        style={{
          display: 'flex', alignItems: 'center', gap: 8, height: 34, padding: '0 12px 0 5px',
          borderRadius: 999, cursor: 'pointer', background: 'var(--bg-card)',
          border: '1px solid var(--border)', color: 'var(--txt)',
          transition: 'border-color 0.18s ease, box-shadow 0.18s ease',
        }}>
        <Avatar user={user} size={26} />
        <span style={{ fontSize: 12.5, fontWeight: 800, maxWidth: 110, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {display}
        </span>
        <span style={{ color: 'var(--txt-dim)', display: 'inline-flex' }}><PersonIcon size={13} /></span>
      </button>

      {open && (
        <div className={`fade-pop${closing ? ' closing' : ''}`} style={{
          position: 'absolute', top: 'calc(100% + 10px)', right: 0, zIndex: 1000, width: 296,
          background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 14,
          boxShadow: '0 16px 44px rgba(0,0,0,0.4)', overflow: 'hidden',
        }}>
          {/* 계정 정보 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '16px 18px', borderBottom: '1px solid var(--border)', background: 'var(--bg-card)' }}>
            <Avatar user={user} size={44} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 14.5, fontWeight: 800, color: 'var(--txt)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{display}</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 3 }}>
                <span style={{ fontSize: 11.5, color: 'var(--txt-muted)' }}>@{user.username}</span>
                <span style={{
                  fontSize: 9.5, fontWeight: 800, padding: '1.5px 8px', borderRadius: 999,
                  background: user.is_admin ? 'color-mix(in srgb, var(--accent) 16%, transparent)' : 'rgba(148,163,184,0.14)',
                  color: user.is_admin ? 'var(--accent-p)' : 'var(--txt-muted)',
                }}>{user.is_admin ? '관리자' : '일반'}</span>
              </div>
            </div>
          </div>

          <div style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* 닉네임 */}
            <div>
              <div style={LABEL}>닉네임</div>
              <div style={{ display: 'flex', gap: 6 }}>
                <input style={INPUT} value={nick} maxLength={20} placeholder="표시할 이름"
                  onChange={(e) => { setNick(e.target.value); setMsg(null) }}
                  onKeyDown={(e) => { if (e.key === 'Enter') saveNickname() }} />
                <button onClick={saveNickname} disabled={nickBusy || nick.trim() === (user.nickname ?? '')}
                  style={{
                    padding: '0 14px', fontSize: 12, fontWeight: 700, cursor: 'pointer', borderRadius: 8,
                    border: '1px solid transparent', background: 'linear-gradient(135deg, var(--accent), var(--accent-p))',
                    color: '#fff', opacity: nickBusy || nick.trim() === (user.nickname ?? '') ? 0.45 : 1, flexShrink: 0,
                  }}>저장</button>
              </div>
            </div>

            {/* 비밀번호 재설정 — 클릭 시 설정/취소 확인 팝업 */}
            <button onClick={() => { requestClose(); setPwModal(true) }}
              style={{
                padding: '9px 0', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', borderRadius: 8,
                background: 'var(--bg-card)', color: 'var(--txt)', border: '1px solid var(--border)',
              }}>
              🔑 비밀번호 재설정…
            </button>

            {msg && (
              <div style={{ fontSize: 11.5, fontWeight: 600, color: msg.ok ? 'var(--success)' : 'var(--error)' }}>
                {msg.ok ? '✓ ' : ''}{msg.text}
              </div>
            )}
          </div>

          {/* 로그아웃 */}
          <div style={{ padding: '12px 18px', borderTop: '1px solid var(--border)' }}>
            <button onClick={logout}
              style={{
                width: '100%', padding: '9px 0', fontSize: 12.5, fontWeight: 800, cursor: 'pointer',
                borderRadius: 9, border: '1px solid rgba(239,68,68,0.35)',
                background: 'rgba(239,68,68,0.10)', color: 'var(--error)',
                transition: 'background 0.18s ease',
              }}>
              ⏻ 로그아웃
            </button>
          </div>
        </div>
      )}

      {/* 비밀번호 재설정 확인 팝업 — 팝오버와 독립적으로 열림 (ESC/취소로 닫기) */}
      {pwModal && <PasswordResetModal username={user.username} onClose={() => setPwModal(false)} />}
    </div>
  )
}
