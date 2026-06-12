import { useCallback, useState } from 'react'
import { api } from '../api/client'

// ADMIN — 비밀번호 검증 후 진입, 잠금 비밀번호 변경.
// 비밀번호는 백엔드 DB에 PBKDF2 해시로만 저장된다 (평문 미보관).

export default function Admin() {
  const [unlocked, setUnlocked] = useState(false)
  const [pw, setPw] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // 변경 폼
  const [newPw, setNewPw] = useState('')
  const [confirmPw, setConfirmPw] = useState('')
  const [currentPw, setCurrentPw] = useState('') // 검증에 사용한 비번 보관 → 변경 시 current로
  const [done, setDone] = useState(false)

  const verify = useCallback(async () => {
    if (!pw || busy) return
    setBusy(true)
    setError(null)
    try {
      const r = await api.adminVerify(pw)
      if (r.ok) {
        setCurrentPw(pw)
        setUnlocked(true)
        setPw('')
      } else {
        setError('비밀번호가 일치하지 않습니다')
        setPw('')
      }
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }, [pw, busy])

  const change = useCallback(async () => {
    setError(null)
    setDone(false)
    if (newPw.length < 4) { setError('새 비밀번호는 4자 이상이어야 합니다'); return }
    if (newPw !== confirmPw) { setError('새 비밀번호 확인이 일치하지 않습니다'); return }
    setBusy(true)
    try {
      await api.adminChangePassword(currentPw, newPw)
      setCurrentPw(newPw)
      setNewPw(''); setConfirmPw('')
      setDone(true)
    } catch (e) {
      setError(String(e).replace(/^Error:\s*/, ''))
    } finally {
      setBusy(false)
    }
  }, [currentPw, newPw, confirmPw])

  const inputStyle: React.CSSProperties = {
    background: 'var(--bg-surface)', color: 'var(--txt)',
    border: '1px solid var(--border)', borderRadius: 8,
    padding: '9px 12px', fontSize: 13, width: 260,
  }

  if (!unlocked) {
    return (
      <div>
        <div className="page-title">ADMIN</div>
        <div className="section-card" style={{ maxWidth: 420 }}>
          <h3>관리 접근</h3>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              type="password"
              autoFocus
              style={inputStyle}
              placeholder="비밀번호"
              value={pw}
              onChange={(e) => { setPw(e.target.value); setError(null) }}
              onKeyDown={(e) => { if (e.key === 'Enter') verify() }}
            />
            <button className="dash-btn-accent" onClick={verify} disabled={busy || !pw}>
              {busy ? '확인 중…' : '입장'}
            </button>
          </div>
          {error && <div style={{ marginTop: 10, fontSize: 12, color: 'var(--error)' }}>{error}</div>}
        </div>
      </div>
    )
  }

  return (
    <div>
      <div className="page-title">ADMIN</div>
      <div className="section-card" style={{ maxWidth: 480 }}>
        <h3>잠금 비밀번호 변경</h3>
        <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginBottom: 14, lineHeight: 1.6 }}>
          주식 현황 탭 잠금과 ADMIN 입장에 사용되는 비밀번호입니다.
          DB에는 PBKDF2-SHA256 해시로만 저장됩니다.
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <input type="password" style={inputStyle} placeholder="새 비밀번호 (4자 이상)"
            value={newPw} onChange={(e) => { setNewPw(e.target.value); setDone(false) }} />
          <input type="password" style={inputStyle} placeholder="새 비밀번호 확인"
            value={confirmPw} onChange={(e) => { setConfirmPw(e.target.value); setDone(false) }}
            onKeyDown={(e) => { if (e.key === 'Enter') change() }} />
          <div>
            <button className="dash-btn-accent" onClick={change} disabled={busy || !newPw || !confirmPw}>
              {busy ? '변경 중…' : '비밀번호 변경'}
            </button>
          </div>
        </div>
        {error && <div style={{ marginTop: 10, fontSize: 12, color: 'var(--error)' }}>{error}</div>}
        {done && <div style={{ marginTop: 10, fontSize: 12, color: 'var(--success)' }}>✓ 변경되었습니다 — 다음 잠금 해제부터 새 비밀번호가 적용됩니다.</div>}
      </div>
    </div>
  )
}
