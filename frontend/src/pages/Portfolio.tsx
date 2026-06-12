import { useCallback, useRef, useState } from 'react'
import { api } from '../api/client'
import PortfolioTab from '../components/PortfolioTab'

// 주식 현황 — 은닉(스텔스) 구조.
// 기본 상태는 가짜 404 페이지. 같은 영역을 1.2초 간격 내 3연속 클릭하면
// 비밀번호 입력이 나타나고, 검증되면 실제 현황이 열린다.
// 잠금 해제는 sessionStorage에 보관 — 한 번 풀면 창이 열려 있는 동안(탭 세션)
// 다른 탭을 오가도 유지되고, LOCK 버튼 또는 창/프로그램 종료 시 다시 잠긴다.

type Stage = 'locked' | 'prompt' | 'open'

const UNLOCK_KEY = 'maestro_portfolio_unlocked'

// 전형적인 서버 404처럼 보이는 위장 페이지 (다크 테마와 무관하게 흰 배경)
function Fake404({ onSecretClick }: { onSecretClick: () => void }) {
  return (
    <div
      onClick={onSecretClick}
      style={{
        position: 'absolute', inset: 0,
        background: '#ffffff', color: '#000000',
        fontFamily: 'Times New Roman, serif',
        padding: '28px 32px', cursor: 'default', userSelect: 'none',
      }}
    >
      <h1 style={{ fontSize: 24, fontWeight: 700, marginBottom: 10 }}>404 Not Found</h1>
      <hr style={{ border: 'none', borderTop: '1px solid #999', margin: '8px 0 12px' }} />
      <p style={{ fontSize: 14, color: '#333' }}>
        The requested URL was not found on this server.
      </p>
    </div>
  )
}

export default function Portfolio() {
  // 세션에 잠금 해제 기록이 있으면 바로 open으로 시작 (탭 전환에도 유지)
  const [stage, setStage] = useState<Stage>(
    () => (sessionStorage.getItem(UNLOCK_KEY) === '1' ? 'open' : 'locked'),
  )
  const [pw, setPw] = useState('')
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const clickCount = useRef(0)
  const lastClick = useRef(0)

  const handleSecretClick = useCallback(() => {
    const now = Date.now()
    clickCount.current = now - lastClick.current < 1200 ? clickCount.current + 1 : 1
    lastClick.current = now
    if (clickCount.current >= 3) {
      clickCount.current = 0
      setStage('prompt')
      setPw('')
      setError(false)
    }
  }, [])

  const submit = useCallback(async () => {
    if (!pw || busy) return
    setBusy(true)
    try {
      const r = await api.adminVerify(pw)
      if (r.ok) {
        sessionStorage.setItem(UNLOCK_KEY, '1')  // 세션 동안 해제 유지
        setStage('open')
      } else {
        setError(true)
        setPw('')
      }
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }, [pw, busy])

  if (stage === 'open') {
    return (
      <div>
        <div className="page-title">주식 현황</div>
        <PortfolioTab onLock={() => { sessionStorage.removeItem(UNLOCK_KEY); setStage('locked'); setPw('') }} />
      </div>
    )
  }

  // locked / prompt — 404 위장 (page-title 없이 전체 영역)
  return (
    <div style={{ position: 'relative', minHeight: 'calc(100vh - 130px)' }}>
      <Fake404 onSecretClick={handleSecretClick} />
      {stage === 'prompt' && (
        <div style={{
          position: 'absolute', top: 110, left: 32,
          background: '#f5f5f5', border: '1px solid #ccc', borderRadius: 4,
          padding: '10px 12px', display: 'flex', gap: 8, alignItems: 'center',
          boxShadow: '0 2px 8px rgba(0,0,0,0.15)',
        }}>
          <input
            type="password"
            autoFocus
            value={pw}
            onChange={(e) => { setPw(e.target.value); setError(false) }}
            onKeyDown={(e) => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') setStage('locked') }}
            placeholder="••••"
            style={{
              width: 130, padding: '6px 9px', fontSize: 13,
              border: `1px solid ${error ? '#dc2626' : '#aaa'}`, borderRadius: 3,
              background: '#fff', color: '#111', outline: 'none',
            }}
          />
          <button
            onClick={submit}
            disabled={busy || !pw}
            style={{
              padding: '6px 12px', fontSize: 12, cursor: 'pointer',
              background: '#444', color: '#fff', border: 'none', borderRadius: 3,
            }}
          >
            {busy ? '…' : 'OK'}
          </button>
        </div>
      )}
    </div>
  )
}
