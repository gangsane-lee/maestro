import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  api, type HealthState, type NewsWatch, type Schedule, type Stats,
  type TickerQuote, type UsageInfo,
} from '../../api/client'

// 대시보드 위젯 모음 — StatusStrip · UsageTiles · QuoteWatch · QuickActions ·
// InsightPanel · BriefingWidget. 각 위젯이 자기 폴링을 소유한다.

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

  useEffect(() => {
    let cancelled = false
    const poll = () => {
      api.getHealth()
        .then((h) => { if (!cancelled) { setHealth(h); setDead(false) } })
        .catch(() => { if (!cancelled) setDead(true) })
    }
    poll()
    const id = setInterval(poll, 30_000)
    return () => { cancelled = true; clearInterval(id) }
  }, [])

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
          <span style={{ color: health.queue.running.length ? 'var(--mc-running)' : 'var(--txt-muted)' }}>
            ⚙ 실행 {health.queue.running.length}/{health.queue.max_concurrent}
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
  useEffect(() => {
    let cancelled = false
    const poll = () => api.getUsage().then((u) => { if (!cancelled) setUsage(u) }).catch(() => {})
    poll()
    const id = setInterval(poll, 60_000)
    return () => { cancelled = true; clearInterval(id) }
  }, [])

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

// ── ③ 관심종목 시세 워치 (상세 표시 + 순서 변경) ─────────────────────────────
function fmtQuotePrice(q: TickerQuote): string {
  if (q.price == null) return '—'
  const cur = q.currency
  const digits = q.market === 'KR' ? 0 : 2
  const n = q.price.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })
  if (cur === 'KRW') return `${n}원`
  if (cur === 'USD') return `$${n}`
  return cur ? `${n} ${cur}` : n
}

function fmtChange(q: TickerQuote): string {
  const ch = q.change ?? 0
  const sign = ch >= 0 ? '+' : '−'
  const digits = q.market === 'KR' ? 0 : 2
  const abs = Math.abs(ch).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })
  return `${sign}${abs} (${ch >= 0 ? '+' : '−'}${Math.abs(q.change_pct ?? 0).toFixed(2)}%)`
}

export function QuoteWatch() {
  const [items, setItems] = useState<TickerQuote[]>([])
  const [symbol, setSymbol] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const refresh = useCallback(() => {
    api.getQuotes().then((r) => setItems(r.items)).catch(() => {})
  }, [])

  useEffect(() => {
    refresh()
    const id = setInterval(refresh, 300_000) // 백엔드 캐시 10분 — 5분 폴링이면 충분
    return () => clearInterval(id)
  }, [refresh])

  const add = async () => {
    if (!symbol.trim()) return
    setBusy(true); setErr(null)
    try {
      await api.createTickerWatch({ symbol: symbol.trim() })
      setSymbol('')
      refresh()
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ''))
    } finally {
      setBusy(false)
    }
  }

  // 순서 변경 — 낙관적 업데이트 후 서버에 저장
  const move = (idx: number, dir: -1 | 1) => {
    const next = [...items]
    const j = idx + dir
    if (j < 0 || j >= next.length) return
    ;[next[idx], next[j]] = [next[j], next[idx]]
    setItems(next)
    api.reorderTickerWatches(next.map((q) => q.id)).catch(() => refresh())
  }

  const stateColor = (q: TickerQuote) =>
    q.market_state === 'PRE' || q.market_state === 'PREPRE' ? '#fbbf24'
      : q.market_state?.startsWith('POST') ? '#a78bfa'
        : q.market_state === 'CLOSED' ? 'var(--txt-dim)' : '#34d399'

  return (
    <div className="section-card" style={{ marginBottom: 0 }}>
      <h3>📈 관심종목</h3>
      <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
        <input
          className="dash-input"
          placeholder="티커로 조회·추가 (예: 005930, AAPL, BTC-USD)"
          value={symbol}
          onChange={(e) => setSymbol(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') add() }}
        />
        <button className="dash-btn-accent" onClick={add} disabled={busy || !symbol.trim()}>
          {busy ? '확인 중…' : '추가'}
        </button>
      </div>
      {err && <div style={{ fontSize: 11, color: 'var(--error)', marginBottom: 8 }}>{err}</div>}
      {items.length === 0 ? (
        <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>티커를 입력해 관심종목을 추가하세요 (지연 시세).</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {items.map((q, idx) => {
            const up = (q.change_pct ?? 0) >= 0
            const col = q.error ? 'var(--txt-muted)' : up ? '#f87171' : '#60a5fa' // 한국식 상승빨강·하락파랑
            return (
              <div key={q.id} className="quote-row" style={{ alignItems: 'stretch' }}>
                {/* 순서 변경 */}
                <span style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 1 }}>
                  <button className="quote-move" title="위로" disabled={idx === 0} onClick={() => move(idx, -1)}>▲</button>
                  <button className="quote-move" title="아래로" disabled={idx === items.length - 1} onClick={() => move(idx, 1)}>▼</button>
                </span>
                {/* 종목명 + 티커 + 시장 */}
                <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
                  <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--txt)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {q.label || q.name || q.ticker}
                  </span>
                  <span style={{ fontSize: 10.5, color: 'var(--txt-muted)', display: 'flex', gap: 6, alignItems: 'center' }}>
                    <b style={{ color: 'var(--txt-muted)' }}>{q.ticker ?? q.symbol}</b>
                    {q.market && <span>· {q.market}</span>}
                    {q.market_label && <span style={{ color: stateColor(q) }}>· {q.market_label}</span>}
                  </span>
                </span>
                {/* 가격 + 등락(액/%) */}
                <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', justifyContent: 'center' }}>
                  <span style={{ fontWeight: 700, fontSize: 13, fontVariantNumeric: 'tabular-nums', color: 'var(--txt)' }}>
                    {fmtQuotePrice(q)}
                  </span>
                  <span style={{ fontSize: 11, fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: col }}>
                    {q.error ? '조회 실패' : `${up ? '▲' : '▼'} ${fmtChange(q)}`}
                  </span>
                  {q.is_extended && q.regular_price != null && (
                    <span style={{ fontSize: 9.5, color: 'var(--txt-dim)' }}>
                      정규 {q.regular_price.toLocaleString(undefined, { maximumFractionDigits: q.market === 'KR' ? 0 : 2 })}
                    </span>
                  )}
                </span>
                <button
                  className="quote-del"
                  title="삭제"
                  onClick={() => api.deleteTickerWatch(q.id).then(refresh)}
                >✕</button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

// ── ④ 빠른 실행 패널 ─────────────────────────────────────────────────────────
const PRESET_KEY = 'mc_quick_presets'
const DEFAULT_PRESETS = [
  { label: '오늘 시황 브리핑', mission: '오늘 코스피·나스닥 주요 지수와 반도체 섹터 시황을 간단히 브리핑해줘' },
  { label: '관심 뉴스 요약', mission: '오늘 수집된 뉴스 브리핑 키워드들의 핵심 이슈를 3줄로 요약해줘' },
]

export function QuickActions({ recentMissions }: { recentMissions: { mission: string }[] }) {
  const navigate = useNavigate()
  const [presets, setPresets] = useState<{ label: string; mission: string }[]>(() => {
    try {
      const raw = localStorage.getItem(PRESET_KEY)
      return raw ? JSON.parse(raw) : DEFAULT_PRESETS
    } catch { return DEFAULT_PRESETS }
  })
  const [adding, setAdding] = useState(false)
  const [newLabel, setNewLabel] = useState('')
  const [newMission, setNewMission] = useState('')

  const save = (next: { label: string; mission: string }[]) => {
    setPresets(next)
    localStorage.setItem(PRESET_KEY, JSON.stringify(next))
  }

  // 최근 100건에서 2회 이상 실행된 미션 자동 추천 (프리셋과 중복 제외)
  const suggested = useMemo(() => {
    const norm = (s: string) => s.trim().replace(/\s+/g, ' ')
    const freq = new Map<string, number>()
    for (const m of recentMissions) {
      const k = norm(m.mission)
      if (k.length < 6 || k.length > 120) continue
      freq.set(k, (freq.get(k) ?? 0) + 1)
    }
    const presetSet = new Set(presets.map((p) => norm(p.mission)))
    return [...freq.entries()]
      .filter(([k, n]) => n >= 2 && !presetSet.has(k))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
  }, [recentMissions, presets])

  const run = (mission: string) => navigate('/mission', { state: { prefill: mission } })

  return (
    <div className="section-card" style={{ marginBottom: 0 }}>
      <h3>⚡ 빠른 실행</h3>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {presets.map((p, i) => (
          <span key={i} className="quick-chip" title={p.mission}>
            <button className="quick-chip-run" onClick={() => run(p.mission)}>{p.label}</button>
            <button
              className="quick-chip-del"
              title="프리셋 삭제"
              onClick={() => save(presets.filter((_, j) => j !== i))}
            >✕</button>
          </span>
        ))}
        <button className="quick-chip-add" onClick={() => setAdding((v) => !v)}>
          {adding ? '✕ 취소' : '＋ 프리셋'}
        </button>
      </div>
      {adding && (
        <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
          <input className="dash-input" style={{ width: 140 }} placeholder="버튼 이름" value={newLabel} onChange={(e) => setNewLabel(e.target.value)} />
          <input className="dash-input" style={{ flex: 1, minWidth: 200 }} placeholder="실행할 미션 내용" value={newMission} onChange={(e) => setNewMission(e.target.value)} />
          <button
            className="dash-btn-accent"
            disabled={!newLabel.trim() || !newMission.trim()}
            onClick={() => {
              save([...presets, { label: newLabel.trim(), mission: newMission.trim() }])
              setNewLabel(''); setNewMission(''); setAdding(false)
            }}
          >저장</button>
        </div>
      )}
      {suggested.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <div style={{ fontSize: 10, color: 'var(--txt-muted)', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 6 }}>자주 실행한 미션</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {suggested.map(([mission, n]) => (
              <button key={mission} className="quick-suggest" onClick={() => run(mission)} title={mission}>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{mission}</span>
                <span style={{ flexShrink: 0, color: 'var(--txt-muted)', fontSize: 10 }}>{n}회</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

// ── ⑤ 미션 인사이트 (도메인 분포 + 비용 TOP) ─────────────────────────────────
const DOMAIN_LABEL: Record<string, { name: string; color: string }> = {
  general: { name: '일반',     color: '#94a3b8' },
  dev:     { name: '코딩',     color: '#60a5fa' },
  invest:  { name: '주식',     color: '#a78bfa' },
  wealth:  { name: '자산관리', color: '#34d399' },
}

export function InsightPanel({ stats, agentDomains }: {
  stats: Stats | null
  agentDomains: Record<string, string>
}) {
  const { domains, topCost, totalRuns } = useMemo(() => {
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
    return { domains: dom, topCost: costs.slice(0, 5), totalRuns: runs }
  }, [stats, agentDomains])

  const maxCost = topCost[0]?.cost ?? 1

  return (
    <div className="section-card" style={{ marginBottom: 0 }}>
      <h3>📊 최근 7일 활동 인사이트</h3>
      {totalRuns === 0 ? (
        <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>최근 7일 실행 기록이 없습니다.</div>
      ) : (
        <>
          {/* 도메인 분포 가로 스택바 + 범례 */}
          <div className="domain-bar">
            {Object.entries(domains).map(([d, n]) => (
              <div key={d} style={{ width: `${(n / totalRuns) * 100}%`, background: DOMAIN_LABEL[d]?.color ?? '#64748b' }} />
            ))}
          </div>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 8, marginBottom: 16 }}>
            {Object.entries(domains).sort((a, b) => b[1] - a[1]).map(([d, n]) => (
              <span key={d} style={{ fontSize: 11, color: 'var(--txt-muted)', display: 'flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 8, height: 8, borderRadius: 2, background: DOMAIN_LABEL[d]?.color }} />
                {DOMAIN_LABEL[d]?.name ?? d} {n}건 ({Math.round((n / totalRuns) * 100)}%)
              </span>
            ))}
          </div>
          {/* 비용 TOP 5 에이전트 */}
          <div style={{ fontSize: 10, color: 'var(--txt-muted)', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 8 }}>비용 TOP 에이전트</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            {topCost.map((c) => (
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
  const [schedules, setSchedules] = useState<Schedule[]>([])
  const [busy, setBusy] = useState(false)
  const navigate = useNavigate()

  const load = useCallback(() => {
    api.listNewsWatches().then(setWatches).catch(() => {})
    api.listSchedules().then(setSchedules).catch(() => {})
  }, [])

  useEffect(() => {
    load()
    const id = setInterval(load, 60_000)
    return () => clearInterval(id)
  }, [load])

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

  const upcoming = useMemo(() => {
    const evts: { name: string; at: number; icon: string }[] = []
    for (const s of schedules) {
      if (s.enabled && s.next_run_at) evts.push({ name: s.name, at: s.next_run_at, icon: '⏰' })
    }
    for (const w of watches) {
      if (w.enabled && w.next_run_at) evts.push({ name: `뉴스 · ${w.keyword}`, at: w.next_run_at, icon: '📰' })
    }
    return evts.sort((a, b) => a.at - b.at).slice(0, 3)
  }, [schedules, watches])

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

  return (
    <div className="section-card" style={{ marginBottom: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14 }}>
        <h3 style={{ margin: 0 }}>📰 오늘의 브리핑</h3>
        {totalItems > 0 && <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>{blocks.length}개 키워드 · {totalItems}건</span>}
        <button
          onClick={refreshAll} disabled={busy}
          title="활성 키워드 즉시 수집"
          style={{ marginLeft: 'auto', padding: '3px 10px', fontSize: 11, cursor: busy ? 'wait' : 'pointer', borderRadius: 6, background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)' }}
        >
          {busy ? '수집 중…' : '↻ 새로고침'}
        </button>
      </div>
      {blocks.length === 0 ? (
        <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginBottom: 12 }}>
          수집된 뉴스가 없습니다 — <a style={{ color: 'var(--accent)', cursor: 'pointer' }} onClick={() => navigate('/news')}>뉴스 브리핑에서 키워드 추가</a>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 14 }}>
          {blocks.map((b) => (
            <div key={b.keyword}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 5 }}>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--accent)' }}>{b.keyword}</span>
                {b.lastRun && <span style={{ fontSize: 10, color: 'var(--txt-dim)' }}>{newsDateFmt({ published_ts: b.lastRun })} 수집</span>}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {b.items.map((it, i) => (
                  <a key={i} href={it.link} target="_blank" rel="noreferrer"
                    style={{ textDecoration: 'none', display: 'block' }}>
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
      {upcoming.length > 0 && (
        <>
          <div style={{ fontSize: 10, color: 'var(--txt-muted)', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 6 }}>다음 일정</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {upcoming.map((e, i) => (
              <div key={i} style={{ display: 'flex', gap: 8, fontSize: 12, alignItems: 'center' }}>
                <span>{e.icon}</span>
                <span style={{ color: 'var(--txt)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{e.name}</span>
                <span style={{ color: 'var(--warn)', fontWeight: 600, flexShrink: 0 }}>{untilFmt(e.at)}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
