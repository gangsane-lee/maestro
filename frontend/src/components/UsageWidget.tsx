import { useEffect, useState } from 'react'
import { api, type UsageInfo } from '../api/client'

// 잔여 시간 라벨 — 1시간 미만은 분 단위만, 1분 미만·경과는 "곧 재설정" (Usage.tsx와 동일 복사본)
function formatRemaining(resetMs: number, now: number) {
  const diff = resetMs - now
  if (diff < 60_000) return '곧 재설정'
  const mins = Math.floor(diff / 60_000)
  const h = Math.floor(mins / 60)
  return h > 0 ? `${h}시간 ${mins % 60}분 남음` : `${mins}분 남음`
}

export default function UsageWidget() {
  const [usage, setUsage] = useState<UsageInfo | null>(null)

  useEffect(() => {
    const fetchUsage = () => api.getUsage().then(setUsage).catch(() => {})
    fetchUsage()
    const id = setInterval(fetchUsage, 60_000)
    return () => clearInterval(id)
  }, [])

  if (!usage) return null

  // 계정 연동 시 실제 세션(5시간) 한도 사용률, 미연동 시 로컬 비용 % 폴백
  const account = usage.account
  const session = account?.available ? account.session : null
  const pct = session ? Math.min(100, session.pct) : usage.used_pct
  // 60초 폴링이 매번 리렌더를 유발하므로 잔여 시간은 렌더 시점 계산으로 충분
  const resetAt = session?.resets_at ? new Date(session.resets_at) : null
  const resetLabel = resetAt && !isNaN(resetAt.getTime())
    ? `${resetAt.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })} 재설정 · ${formatRemaining(resetAt.getTime(), Date.now())}`
    : usage.reset_str

  return (
    <div className="usage-widget">
      <div className="usage-plan">
        {usage.plan}{!account?.available && <span className="usage-mult"> ({usage.multiplier})</span>}
      </div>
      <div className="usage-label">현재 세션{session ? '' : ' (로컬 비용 기준)'}</div>
      <div className="usage-bar-wrap">
        <div className="usage-bar-fill" style={{ width: `${pct}%` }} />
      </div>
      <div className="usage-row">
        <span className="usage-reset">{resetLabel}</span>
        <span className="usage-pct">{pct}% 사용됨</span>
      </div>
      <div className="usage-cost">${usage.used_cost_usd.toFixed(4)} / ${usage.limit_usd}</div>
    </div>
  )
}
