import { lazy, Suspense, useContext, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, MissionSummary, QueueState, Stats } from '../api/client'
import { ActiveMissionsContext } from '../App'
import { getAuthUser } from '../components/LoginGate'
import { isAdminUser } from '../lib/navConfig'
import { AGENT_META } from '../components/AgentVillage'
import AgentStatusBoard from '../components/dashboard/AgentStatusBoard'
import MemoryBookDigest from '../components/dashboard/MemoryBookDigest'
import WeeklySchedule from '../components/dashboard/WeeklySchedule'
import WatchFavorites from '../components/dashboard/WatchFavorites'
import {
  BriefingWidget, InsightPanel, StatusStrip, UsageTiles,
} from '../components/dashboard/Widgets'
import { STORAGE_KEYS, getJSON } from '../lib/storage'

// devextreme viz(차트)·grid를 쓰는 유일한 대시보드 구간 — lazy로 분리해
// 랜딩 첫 페인트가 vendor-dx-viz/grid 청크(수 MB)를 기다리지 않게 한다.
const RecentActivity = lazy(() => import('../components/dashboard/RecentActivity'))

// ── Dashboard ─────────────────────────────────────────────────────────────────

export default function Dashboard() {
  const [stats, setStats]     = useState<Stats | null>(null)
  const [missions, setMissions] = useState<MissionSummary[]>([])
  const [queue, setQueue]     = useState<QueueState | null>(null)
  const navigate              = useNavigate()
  const { runningAgents, allAgents } = useContext(ActiveMissionsContext)
  const admin = isAdminUser()

  // deps를 boolean으로 — 에이전트 '개수' 변동마다 effect 재실행 + 즉시 refresh가
  // 다시 발화하던 버스트 요청 제거 (실행중 여부 경계에서만 간격 전환)
  const active = runningAgents.size > 0
  useEffect(() => {
    if (!admin) return  // 제한 계정은 통계·미션·대기열 위젯이 없으므로 폴링도 생략
    let cancelled = false
    const refresh = () => {
      if (document.hidden) return  // 백그라운드 탭은 스킵 — 타이머 체인은 계속 돌아 복귀 시 재개
      api.getStats().then((s) => { if (!cancelled) setStats(s) }).catch(console.error)
      // 표시는 10건(slice)뿐인데 100건을 받던 payload 낭비 제거
      api.listMissions(10).then((m) => { if (!cancelled) setMissions(m) }).catch(console.error)
      api.getQueueState().then((q) => { if (!cancelled) setQueue(q) }).catch(() => {})
    }
    refresh()
    // 10초 간격 + 활성 미션 있으면 더 자주(4초)
    const tick = () => {
      const interval = active ? 4000 : 10000
      const id = window.setTimeout(() => {
        if (cancelled) return
        refresh()
        tick()
      }, interval)
      return id
    }
    const id = tick()
    return () => { cancelled = true; clearTimeout(id) }
  }, [active, admin])

  const disabledSet = useMemo(
    () => new Set(getJSON<string[]>(STORAGE_KEYS.disabledAgents, [])),
    [],
  )

  // 도메인 매핑 — API의 allAgents 우선, 없으면 AGENT_META 폴백
  const agentDomains = useMemo(() => {
    const map: Record<string, string> = {}
    for (const [name, meta] of Object.entries(AGENT_META)) map[name] = meta.domain
    for (const a of allAgents) map[a.name] = a.domain
    return map
  }, [allAgents])

  // ── 제한 계정(관리자 아님) 대시보드 — 접근 가능한 콘텐츠(일정·브리핑)만.
  // 비용·시스템 상태·에이전트·미션·메모리북·관심종목 등 운영 정보는 관리자 전용.
  if (!admin) {
    const u = getAuthUser()
    const today = new Date().toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' })
    return (
      <div>
        <div className="page-title">대시보드</div>

        {/* 인사 카드 + 바로가기 */}
        <div className="section-card" style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          <span style={{
            width: 44, height: 44, borderRadius: '50%', flexShrink: 0,
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            background: 'linear-gradient(135deg, var(--accent), var(--accent-p))',
            color: '#fff', fontSize: 19, fontWeight: 800,
          }}>{(u?.nickname || u?.username || '?').trim().charAt(0).toUpperCase()}</span>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--txt)' }}>
              👋 안녕하세요, {u?.nickname || u?.username}님
            </div>
            <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginTop: 2 }}>{today} · 오늘의 일정과 뉴스 브리핑입니다.</div>
          </div>
          <span style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button onClick={() => navigate('/news-feed')}
              style={{ padding: '8px 16px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', borderRadius: 9, border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--txt)' }}>
              📰 뉴스룸
            </button>
            <button onClick={() => navigate('/calendar')}
              style={{ padding: '8px 16px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', borderRadius: 9, border: '1px solid transparent', background: 'linear-gradient(135deg, var(--accent), var(--accent-p))', color: '#fff' }}>
              📅 경제 캘린더
            </button>
          </span>
        </div>

        {/* 주간 일정 — 클릭 시 상세 팝업 → 경제 캘린더 이동 */}
        <WeeklySchedule />

        {/* 오늘의 브리핑 (뉴스) */}
        <BriefingWidget />

        <div style={{ height: 48 }} />
      </div>
    )
  }

  return (
    <div>
      <div className="page-title">대시보드</div>

      {/* 시스템 상태 스트립 — 백엔드·봇·스케줄러·디스크/RAM */}
      <StatusStrip />

      {/* 사용량·비용 타일 6종 */}
      <UsageTiles stats={stats} />

      {/* 에이전트 현황 — 전문 상태 그리드 (접기 가능) */}
      <AgentStatusBoard
        agents={allAgents}
        runningSet={runningAgents}
        disabledSet={disabledSet}
        agentDomains={agentDomains}
      />

      {/* 미션 대기열 — 동시 실행 한도 초과로 대기 중일 때만 표시 */}
      {queue && queue.waiting.length > 0 && (
        <div className="section-card" style={{ borderColor: 'rgba(251,191,36,0.3)' }}>
          <h3 style={{ color: 'var(--warn)' }}>
            ⏳ 대기열 {queue.waiting.length}건 (동시 실행 한도 {queue.max_concurrent}개 · 실행 중 {queue.running.length}개)
          </h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {queue.waiting.map((w) => (
              <div key={w.mission_id} style={{ fontSize: 12, color: 'var(--txt-muted)' }}>
                · {w.preview || w.mission_id}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 활성 미션 라이브 카드 */}
      {runningAgents.size > 0 && (
        <div className="section-card" style={{ borderColor: 'rgba(251,191,36,0.3)', boxShadow: 'var(--glow-running)' }}>
          <h3 style={{ color: 'var(--mc-running)' }}>● 지금 실행 중인 에이전트 ({runningAgents.size})</h3>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {Array.from(runningAgents).map((name) => {
              const meta = AGENT_META[name]
              return (
                <span key={name} className="agent-chip-running" style={{ animation: 'pulse 1.4s ease-in-out infinite' }}>
                  <span style={{ width: 6, height: 6, borderRadius: '50%', background: meta?.color ?? '#fbbf24', boxShadow: `0 0 6px ${meta?.color ?? '#fbbf24'}` }} />
                  {meta?.label ?? name}
                </span>
              )
            })}
          </div>
        </div>
      )}

      {/* 주간 일정 — 메모리북 일정(향후 7일). 오늘의 브리핑 위 */}
      <WeeklySchedule />

      {/* 오늘의 브리핑 — 가로 전체폭 (에이전트 현황처럼), 내부는 좌우 2열 */}
      <BriefingWidget />

      {/* 관심 종목 — 즐겨찾기 섹터 실시간 시세 (메모리북 위) */}
      <WatchFavorites />

      {/* 메모리북 요약 — 캘린더 + 주요 기업별 메모(넘기기) */}
      <MemoryBookDigest />

      {/* 최근 7일 비용 차트 + 최근 미션 목록 (lazy — devextreme viz/grid 분리) */}
      <Suspense fallback={null}>
        <RecentActivity stats={stats} missions={missions} />
      </Suspense>

      {/* 최근 7일 활동 인사이트 — 맨 아래 전체폭 */}
      <InsightPanel stats={stats} agentDomains={agentDomains} />

      {/* 하단 여유 공간 */}
      <div style={{ height: 48 }} />
    </div>
  )
}
