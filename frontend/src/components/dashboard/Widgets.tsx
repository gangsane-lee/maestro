import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  api, type HealthState, type NewsWatch, type Stats,
  type UsageInfo,
} from '../../api/client'
import { DOMAIN_META } from '../../lib/domains'
import { usePolling } from '../../lib/usePolling'

// 대시보드 위젯 모음 — StatusStrip · UsageTiles · InsightPanel · BriefingWidget.
// 각 위젯이 자기 폴링을 소유한다.

function timeAgoFmt(sec: number): string {
  if (sec < 3600) return `${Math.floor(sec / 60)}분`
  if (sec < 86400) return `${Math.floor(sec / 3600)}시간 ${Math.floor((sec % 3600) / 60)}분`
  return `${Math.floor(sec / 86400)}일 ${Math.floor((sec % 86400) / 3600)}시간`
}

function untilFmt(ts: number): string {
  const sec = Math.max(0, ts - Date.now() / 1000)
  if (sec < 60) return '곧'
  if (sec < 3600) return `${Math.round(sec / 60)}분 후`
  if (sec < 86400) return `${Math.floor(sec / 3600)}시간 ${Math.round((sec % 3600) / 60)}분 후`
  return `${Math.floor(sec / 86400)}일 후`
}

// ── ① 시스템 상태 스트립 ─────────────────────────────────────────────────────
export function StatusStrip() {
  const [health, setHealth] = useState<HealthState | null>(null)
  const [dead, setDead] = useState(false)

  usePolling(() => {
    api.getHealth()
      .then((h) => { setHealth(h); setDead(false) })
      .catch(() => setDead(true))
  }, 30_000)

  const dot = (ok: boolean) => (
    <span style={{
      width: 8, height: 8, borderRadius: '50%', display: 'inline-block',
      background: ok ? 'var(--success)' : 'var(--error)',
      boxShadow: ok ? '0 0 6px color-mix(in srgb, var(--success) 60%, transparent)' : '0 0 6px var(--error)',
    }} />
  )

  const disk = health?.system.disk_free_gb ?? null
  const ram = health?.system.ram_used_pct ?? null
  const diskWarn = disk !== null && disk < 8
  const diskCrit = disk !== null && disk < 4
  const ramWarn = ram !== null && ram > 90

  return (
    <div className="status-strip">
      {dead ? (
        <span style={{ color: 'var(--error)', fontWeight: 700 }}>● 백엔드 응답 없음 — 워치독이 5분 내 복구를 시도합니다</span>
      ) : !health ? (
        <span style={{ color: 'var(--txt-muted)' }}>상태 확인 중…</span>
      ) : (
        <>
          <span>{dot(true)} 백엔드 {timeAgoFmt(health.uptime_sec)}</span>
          <span>{dot(health.telegram)} 텔레그램</span>
          <span>{dot(health.scheduler)} 스케줄러</span>
          <span style={{ color: (health.search_load ?? health.queue.running.length) ? 'var(--mc-running)' : 'var(--txt-muted)' }}
            title="채팅 미션 + 메모리북 분석 합산 동시 실행 / 상한">
            ⚙ 검색 {health.search_load ?? health.queue.running.length}/{health.search_cap ?? health.queue.max_concurrent}
            {health.queue.waiting.length > 0 && ` (대기 ${health.queue.waiting.length})`}
          </span>
          <span style={{ color: diskCrit ? 'var(--error)' : diskWarn ? 'var(--warn)' : 'var(--txt-muted)', fontWeight: diskWarn ? 700 : 400 }}>
            💾 {disk?.toFixed(1)}GB 여유{diskCrit ? ' — 디스크 위험!' : diskWarn ? ' — 부족' : ''}
          </span>
          {ram !== null && (
            <span style={{ color: ramWarn ? 'var(--warn)' : 'var(--txt-muted)', fontWeight: ramWarn ? 700 : 400 }}>
              RAM {ram.toFixed(0)}%
            </span>
          )}
        </>
      )}
    </div>
  )
}

// ── ② 사용량·비용 타일 6종 ───────────────────────────────────────────────────
function MiniGauge({ label, pct, resetsAt }: { label: string; pct: number | null; resetsAt?: string | null }) {
  const color = pct === null ? 'var(--txt-muted)'
    : pct >= 90 ? 'var(--error)' : pct >= 70 ? 'var(--warn)' : 'var(--accent)'
  let resetTxt = ''
  if (resetsAt) {
    const sec = (new Date(resetsAt).getTime() - Date.now()) / 1000
    if (sec > 0) resetTxt = `${untilFmt(Date.now() / 1000 + sec).replace(' 후', '')} 후 리셋`
  }
  return (
    <div className="stat-card">
      <div className="stat-label">{label}</div>
      <div className="stat-value" style={{ color, fontSize: 23 }}>
        {pct === null ? '—' : `${pct.toFixed(0)}%`}
      </div>
      <div className="mini-gauge-track">
        <div className="mini-gauge-fill" style={{ width: `${Math.min(100, pct ?? 0)}%`, background: color }} />
      </div>
      {resetTxt && <div style={{ fontSize: 10, color: 'var(--txt-muted)', marginTop: 5 }}>{resetTxt}</div>}
    </div>
  )
}

export function UsageTiles({ stats }: { stats: Stats | null }) {
  const [usage, setUsage] = useState<UsageInfo | null>(null)
  usePolling(() => { api.getUsage().then(setUsage).catch(() => {}) }, 60_000)

  const { todayCost, weekCost } = useMemo(() => {
    const daily = stats?.daily ?? []
    const todayKey = new Date().toISOString().slice(0, 10)
    const today = daily.find((d) => d.date === todayKey)
    return {
      todayCost: today?.total_cost ?? 0,
      weekCost: daily.reduce((acc, d) => acc + d.total_cost, 0),
    }
  }, [stats])

  const acc = usage?.account
  return (
    <div className="stats-grid-6">
      <MiniGauge label="세션 한도 (5시간)" pct={acc?.available ? acc.session?.pct ?? null : null} resetsAt={acc?.session?.resets_at} />
      <MiniGauge label="주간 한도" pct={acc?.available ? acc.weekly?.pct ?? null : null} resetsAt={acc?.weekly?.resets_at} />
      <div className="stat-card">
        <div className="stat-label">오늘 비용</div>
        <div className="stat-value orange">${todayCost.toFixed(2)}</div>
      </div>
      <div className="stat-card">
        <div className="stat-label">최근 7일 비용</div>
        <div className="stat-value orange">${weekCost.toFixed(2)}</div>
      </div>
      <div className="stat-card">
        <div className="stat-label">성공률</div>
        <div className="stat-value green">{stats ? `${stats.success_rate}%` : '—'}</div>
      </div>
      <div className="stat-card">
        <div className="stat-label">전체 미션</div>
        <div className="stat-value blue">{stats?.total_missions ?? '—'}</div>
      </div>
    </div>
  )
}

// ── ⑤ 미션 인사이트 (도메인 분포 + 비용 TOP) ─────────────────────────────────
function insightPageBtn(disabled: boolean): CSSProperties {
  return {
    background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 6,
    color: 'var(--txt-muted)', width: 22, height: 22, lineHeight: 1, cursor: disabled ? 'default' : 'pointer',
    fontSize: 13, opacity: disabled ? 0.4 : 1,
  }
}

export function InsightPanel({ stats, agentDomains }: {
  stats: Stats | null
  agentDomains: Record<string, string>
}) {
  const { domains, allCost, totalRuns } = useMemo(() => {
    const as_ = stats?.agent_stats ?? {}
    const dom: Record<string, number> = {}
    let runs = 0
    const costs: { agent: string; cost: number; count: number }[] = []
    for (const [agent, st] of Object.entries(as_)) {
      const d = agentDomains[agent] ?? 'general'
      dom[d] = (dom[d] ?? 0) + st.count
      runs += st.count
      if (st.cost > 0) costs.push({ agent, cost: st.cost, count: st.count })
    }
    costs.sort((a, b) => b.cost - a.cost)
    return { domains: dom, allCost: costs, totalRuns: runs }
  }, [stats, agentDomains])

  // 비용 TOP 에이전트 — 5개씩 페이지 넘김
  const PER = 5
  const [page, setPage] = useState(0)
  const pageCount = Math.max(1, Math.ceil(allCost.length / PER))
  // 데이터가 줄어 page가 범위를 벗어나면 클램프 — 안 그러면 버튼 핸들러가 원시 page로
  // 동작해 "이전"을 여러 번 눌러야 반응하는 문제 발생.
  useEffect(() => { setPage((p) => Math.min(p, pageCount - 1)) }, [pageCount])
  const safePage = Math.min(page, pageCount - 1)
  const pageItems = allCost.slice(safePage * PER, safePage * PER + PER)
  const maxCost = allCost[0]?.cost ?? 1

  return (
    <div className="section-card">
      <h3>📊 최근 7일 활동 인사이트</h3>
      {totalRuns === 0 ? (
        <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>최근 7일 실행 기록이 없습니다.</div>
      ) : (
        <>
          {/* 도메인 분포 가로 스택바 + 범례 */}
          <div className="domain-bar">
            {Object.entries(domains).map(([d, n]) => (
              <div key={d} style={{ width: `${(n / totalRuns) * 100}%`, background: DOMAIN_META[d]?.color ?? '#64748b' }} />
            ))}
          </div>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 8, marginBottom: 16 }}>
            {Object.entries(domains).sort((a, b) => b[1] - a[1]).map(([d, n]) => (
              <span key={d} style={{ fontSize: 11, color: 'var(--txt-muted)', display: 'flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 8, height: 8, borderRadius: 2, background: DOMAIN_META[d]?.color }} />
                {DOMAIN_META[d]?.ko ?? d} {n}건 ({Math.round((n / totalRuns) * 100)}%)
              </span>
            ))}
          </div>
          {/* 비용 TOP 에이전트 — 페이지 넘김 */}
          <div style={{ display: 'flex', alignItems: 'center', marginBottom: 8 }}>
            <span style={{ fontSize: 10, color: 'var(--txt-muted)', textTransform: 'uppercase', letterSpacing: 0.8 }}>비용 TOP 에이전트 · {allCost.length}종</span>
            {pageCount > 1 && (
              <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
                <button onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={safePage === 0}
                  style={insightPageBtn(safePage === 0)} aria-label="이전">‹</button>
                <span style={{ fontSize: 11, color: 'var(--txt-muted)', fontVariantNumeric: 'tabular-nums' }}>{safePage + 1}/{pageCount}</span>
                <button onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))} disabled={safePage >= pageCount - 1}
                  style={insightPageBtn(safePage >= pageCount - 1)} aria-label="다음">›</button>
              </span>
            )}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            {pageItems.map((c) => (
              <div key={c.agent} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                <span style={{ width: 110, color: 'var(--txt)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.agent}</span>
                <div style={{ flex: 1, height: 7, background: 'var(--bg-card)', borderRadius: 4, overflow: 'hidden' }}>
                  <div style={{ width: `${(c.cost / maxCost) * 100}%`, height: '100%', borderRadius: 4, background: 'linear-gradient(90deg, var(--accent), var(--accent-p))' }} />
                </div>
                <span style={{ width: 70, textAlign: 'right', color: 'var(--warn)', fontVariantNumeric: 'tabular-nums' }}>${c.cost.toFixed(3)}</span>
                <span style={{ width: 38, textAlign: 'right', color: 'var(--txt-muted)', fontSize: 10 }}>{c.count}건</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

// ── ⑥ 오늘의 브리핑 + 다음 일정 ──────────────────────────────────────────────
// 뉴스 발행일 포맷 — published_ts(epoch sec) 우선, 없으면 published 문자열 파싱
function newsDateFmt(item: { published?: string; published_ts?: number }): string {
  let ms: number | null = null
  if (item.published_ts) ms = item.published_ts * 1000
  else if (item.published) {
    const t = new Date(item.published).getTime()
    if (!isNaN(t)) ms = t
  }
  if (ms == null) return ''
  const d = new Date(ms)
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  const yest = new Date(now); yest.setDate(now.getDate() - 1)
  const isYest = d.toDateString() === yest.toDateString()
  const hm = d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })
  if (sameDay) return `오늘 ${hm}`
  if (isYest) return `어제 ${hm}`
  return d.toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' }) + ` ${hm}`
}

export function BriefingWidget() {
  const [watches, setWatches] = useState<NewsWatch[]>([])
  const [busy, setBusy] = useState(false)
  const [page, setPage] = useState(0)
  const navigate = useNavigate()

  const load = useCallback(() => {
    api.listNewsWatches().then(setWatches).catch(() => {})
  }, [])

  usePolling(load, 60_000)

  // 활성 키워드 전체 즉시 수집 후 재로드
  const refreshAll = useCallback(async () => {
    const enabled = watches.filter((w) => w.enabled)
    if (enabled.length === 0) return
    setBusy(true)
    try {
      await Promise.all(enabled.map((w) => api.fetchNewsNow(w.id).catch(() => {})))
      load()
    } finally {
      setBusy(false)
    }
  }, [watches, load])

  // 키워드별 최신순 3건 + 마지막 수집 시각
  const blocks = useMemo(() =>
    watches
      .filter((w) => w.enabled && w.last_items.length > 0)
      .map((w) => ({
        keyword: w.keyword,
        lastRun: w.last_run_at,
        items: [...w.last_items]
          .sort((a, b) => (b.published_ts ?? 0) - (a.published_ts ?? 0))
          .slice(0, 3),
      })),
  [watches])

  const totalItems = blocks.reduce((acc, b) => acc + b.items.length, 0)

  // 상위 5개 키워드만 한 페이지에 — 나머지는 페이지 넘김
  const PER = 5
  const pageCount = Math.max(1, Math.ceil(blocks.length / PER))
  useEffect(() => { setPage((p) => Math.min(p, pageCount - 1)) }, [pageCount])
  const safePage = Math.min(page, pageCount - 1)
  const pageBlocks = blocks.slice(safePage * PER, safePage * PER + PER)

  return (
    <div className="section-card">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14 }}>
        <h3 style={{ margin: 0 }}>📰 오늘의 브리핑</h3>
        {totalItems > 0 && <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>{blocks.length}개 키워드 · {totalItems}건</span>}
        {pageCount > 1 && (
          <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
            <button onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={safePage === 0}
              style={insightPageBtn(safePage === 0)} aria-label="이전">‹</button>
            <span style={{ fontSize: 11, color: 'var(--txt-muted)', fontVariantNumeric: 'tabular-nums' }}>{safePage + 1}/{pageCount}</span>
            <button onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))} disabled={safePage >= pageCount - 1}
              style={insightPageBtn(safePage >= pageCount - 1)} aria-label="다음">›</button>
          </span>
        )}
        <button
          onClick={refreshAll} disabled={busy}
          title="활성 키워드 즉시 수집"
          style={{ marginLeft: pageCount > 1 ? 0 : 'auto', padding: '3px 10px', fontSize: 11, cursor: busy ? 'wait' : 'pointer', borderRadius: 6, background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)' }}
        >
          {busy ? '수집 중…' : '↻ 새로고침'}
        </button>
      </div>
      {blocks.length === 0 ? (
        <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginBottom: 12 }}>
          수집된 뉴스가 없습니다 — <a style={{ color: 'var(--accent)', cursor: 'pointer' }} onClick={() => navigate('/news')}>뉴스 브리핑에서 키워드 추가</a>
        </div>
      ) : (
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
          gap: '14px 28px',
          marginBottom: 14,
        }}>
          {pageBlocks.map((b) => (
            <div key={b.keyword}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 5 }}>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--accent)' }}>{b.keyword}</span>
                {b.lastRun && <span style={{ fontSize: 10, color: 'var(--txt-dim)' }}>{newsDateFmt({ published_ts: b.lastRun })} 수집</span>}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {b.items.map((it, i) => (
                  <a key={i} href={it.link} onClick={(e) => { e.preventDefault(); api.openExternal(it.link).catch(() => window.open(it.link, '_blank', 'noopener')) }}
                    style={{ textDecoration: 'none', display: 'block', cursor: 'pointer' }}>
                    <div className="briefing-link" style={{ marginBottom: 1 }}>· {it.title}</div>
                    <div style={{ fontSize: 10, color: 'var(--txt-dim)', paddingLeft: 9, display: 'flex', gap: 6 }}>
                      {it.source && <span>{it.source}</span>}
                      {newsDateFmt(it) && <span>· {newsDateFmt(it)}</span>}
                    </div>
                  </a>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
