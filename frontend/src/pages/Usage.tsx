import { useCallback, useEffect, useState } from 'react'
import { api, type UsageInfo, type UsageWindow } from '../api/client'
import LoadingOverlay from '../components/LoadingOverlay'
import { usePolling } from '../lib/usePolling'

function formatTime(date: Date) {
  return date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

// 잔여 시간 라벨 — 1시간 미만은 분 단위만, 1분 미만·경과는 "곧 재설정"
// (UsageWidget에도 동일 헬퍼 복사본 — page→component 역방향 import 회피, 단순함 우선)
function formatRemaining(resetMs: number, now: number) {
  const diff = resetMs - now
  if (diff < 60_000) return '곧 재설정'
  const mins = Math.floor(diff / 60_000)
  const h = Math.floor(mins / 60)
  return h > 0 ? `${h}시간 ${mins % 60}분 남음` : `${mins}분 남음`
}

function formatReset(iso: string | null | undefined, now: number) {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  const when = d.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  return `${when} 재설정 · ${formatRemaining(d.getTime(), now)}`
}

function limitColor(pct: number) {
  return pct >= 90 ? '#ef4444' : pct >= 70 ? '#f97316' : '#3b82f6'
}

// 계정 한도 바 1줄 — claude.ai 설정 화면의 사용량 바와 동일한 정보
function LimitBar({ label, window: w, note }: { label: string; window: UsageWindow | null | undefined; note?: string }) {
  // 잔여 시간이 새 fetch 없이도 1분마다 줄어들도록 강제 리렌더 tick
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(id)
  }, [])
  if (!w) return null
  const color = limitColor(w.pct)
  return (
    <div style={{ marginBottom: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6, fontSize: 13 }}>
        <span style={{ color: 'var(--txt)' }}>
          {label}
          {note && <span style={{ color: 'var(--txt-dim)', fontSize: 11, marginLeft: 8 }}>{note}</span>}
        </span>
        <span style={{ color, fontWeight: 600 }}>{w.pct}% 사용됨</span>
      </div>
      <div style={{ height: 10, background: 'var(--border)', borderRadius: 5, overflow: 'hidden' }}>
        <div style={{
          height: '100%',
          width: `${Math.min(100, w.pct)}%`,
          background: color,
          borderRadius: 5,
          transition: 'width 0.4s ease',
        }} />
      </div>
      <div style={{ marginTop: 4, fontSize: 11, color: 'var(--txt-dim)', textAlign: 'right' }}>
        {formatReset(w.resets_at, now)}
      </div>
    </div>
  )
}

export default function Usage() {
  const [usage, setUsage] = useState<UsageInfo | null>(null)
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null)
  const [loading, setLoading] = useState(false)

  const fetchUsage = useCallback((force = false) => {
    setLoading(true)
    api.getUsage(force)  // 수동 새로고침만 30초 클라이언트 캐시 우회
      .then((data) => {
        setUsage(data)
        setLastUpdated(new Date())
      })
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [])

  usePolling(fetchUsage, 60_000)

  const pct = usage?.used_pct ?? 0
  const barColor = pct >= 90 ? '#ef4444' : pct >= 70 ? '#f97316' : '#3b82f6'

  if (loading && !usage) return <LoadingOverlay label="비용 현황을 불러오는 중…" />

  return (
    <div>
      {/* 타이틀 줄 우측: 마지막 업데이트 + 새로고침 (구 하단 위치에서 이동) */}
      <div className="page-title" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <span>비용 현황</span>
        <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10, fontSize: 12, fontWeight: 400, color: 'var(--txt-dim)' }}>
          {lastUpdated ? `마지막 업데이트 ${formatTime(lastUpdated)} · 1분마다 자동 갱신` : '1분마다 자동 갱신'}
          <button
            onClick={() => fetchUsage(true)}
            disabled={loading}
            style={{
              padding: '5px 14px', fontSize: 12, fontWeight: 700,
              cursor: loading ? 'not-allowed' : 'pointer',
              background: 'var(--bg-card)', color: 'var(--txt-muted)',
              border: '1px solid var(--border)', borderRadius: 8,
              opacity: loading ? 0.5 : 1,
            }}
          >
            {loading ? '갱신 중…' : '↻ 새로고침'}
          </button>
        </span>
      </div>

      {/* Claude 계정 사용량 한도 (claude.ai 설정과 동일 수치) */}
      <div className="section-card">
        <h3 style={{ marginTop: 0, marginBottom: 4 }}>
          플랜 사용량 한도
          {usage?.account?.available && usage.account.plan && (
            <span style={{ fontSize: 13, fontWeight: 400, color: 'var(--txt-muted)', marginLeft: 10 }}>
              {usage.account.plan}
            </span>
          )}
        </h3>
        <div style={{ fontSize: 11, color: 'var(--txt-dim)', marginBottom: 16 }}>
          연동된 Claude 계정의 실제 한도 사용률 (claude.ai 설정 화면과 동일)
        </div>
        {usage?.account?.available ? (
          <>
            {usage.account.stale && (
              <div style={{
                fontSize: 11, color: 'var(--warn)', marginBottom: 10,
                padding: '5px 10px', borderRadius: 6,
                background: 'rgba(245,158,11,0.08)', border: '1px solid rgba(245,158,11,0.25)',
              }}>
                ⏳ {usage.account.stale_reason ?? '일시적 조회 제한'} — {
                  usage.account.fetched_at
                    ? `${new Date(usage.account.fetched_at * 1000).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })} 기준 값 표시 중`
                    : '마지막 값 표시 중'
                }
              </div>
            )}
            <LimitBar label="현재 세션" note="5시간 윈도우" window={usage.account.session} />
            <LimitBar label="주간 한도 — 모든 모델" window={usage.account.weekly} />
            <LimitBar label="주간 한도 — Sonnet 전용" window={usage.account.weekly_sonnet} />
            <LimitBar label="주간 한도 — Opus 전용" window={usage.account.weekly_opus} />
          </>
        ) : (
          <div style={{ fontSize: 13, color: 'var(--txt-muted)', padding: '8px 0' }}>
            {usage?.account?.reason ?? 'Claude 계정 사용량을 불러오는 중...'}
          </div>
        )}
      </div>

      {/* 안내 배너 */}
      <div style={{
        padding: '10px 14px',
        marginBottom: 16,
        background: 'var(--card-bg)',
        border: '1px solid var(--border)',
        borderLeft: '3px solid #3b82f6',
        borderRadius: 6,
        fontSize: 12,
        color: 'var(--txt-muted)',
        lineHeight: 1.6,
      }}>
        아래는 MAESTRO가 오늘 실행한 미션의 API 비용 집계입니다 (위의 계정 한도와 별개).
      </div>

      {/* 요약 타일 */}
      <div className="stats-grid">
        <div className="stat-card">
          <div className="stat-label">플랜 설정</div>
          <div className="stat-value blue">{usage?.plan ?? '—'}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">배수</div>
          <div className="stat-value">{usage?.multiplier ?? '—'}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">오늘 사용률</div>
          <div className="stat-value" style={{ color: barColor }}>
            {usage ? `${usage.used_pct}%` : '—'}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">오늘 미션 수</div>
          <div className="stat-value green">{usage?.mission_count ?? '—'}</div>
        </div>
      </div>

      {/* 비용 바 */}
      <div className="section-card">
        <h3 style={{ marginTop: 0, marginBottom: 16 }}>오늘 누적 API 비용</h3>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, fontSize: 13, color: 'var(--txt-muted)' }}>
          <span>${usage?.used_cost_usd.toFixed(4) ?? '0.0000'} 사용</span>
          <span>일일 한도 ${usage?.limit_usd ?? '—'}</span>
        </div>
        <div style={{
          height: 20,
          background: 'var(--border)',
          borderRadius: 10,
          overflow: 'hidden',
        }}>
          <div style={{
            height: '100%',
            width: `${pct}%`,
            background: barColor,
            borderRadius: 10,
            transition: 'width 0.4s ease',
            boxShadow: pct > 0 ? `0 0 8px ${barColor}66` : 'none',
          }} />
        </div>
        <div style={{ marginTop: 8, fontSize: 12, color: 'var(--txt-dim)', textAlign: 'right' }}>
          {pct}% 사용됨 · 자정 기준 초기화
        </div>
      </div>

      {/* 상세 정보 */}
      <div className="section-card">
        <h3 style={{ marginTop: 0, marginBottom: 14 }}>상세 정보</h3>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <tbody>
            {[
              ['사용 비용', usage ? `$${usage.used_cost_usd.toFixed(4)}` : '—'],
              ['일일 한도', usage ? `$${usage.limit_usd}` : '—'],
              ['남은 비용', usage ? `$${(usage.limit_usd - usage.used_cost_usd).toFixed(4)}` : '—'],
              ['오늘 미션 수', usage?.mission_count ?? '—'],
              ['초기화 시간', usage?.reset_str ?? '—'],
            ].map(([label, value]) => (
              <tr key={label as string} style={{ borderBottom: '1px solid var(--border)' }}>
                <td style={{ padding: '10px 0', color: 'var(--txt-muted)', width: 140 }}>{label}</td>
                <td style={{ padding: '10px 0', color: 'var(--txt)', fontWeight: 500 }}>{value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

    </div>
  )
}
