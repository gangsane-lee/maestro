import Drawer from 'devextreme-react/drawer'
import List from 'devextreme-react/list'
import { Component, createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { api, type AgentInfo } from './api/client'
import AgentStatusBar from './components/AgentStatusBar'
import MarketTicker from './components/MarketTicker'
import LoadingOverlay from './components/LoadingOverlay'
import LoginGate from './components/LoginGate'
import SearchPalette from './components/SearchPalette'
import UsageWidget from './components/UsageWidget'
import NotificationBell from './components/NotificationBell'
import ToastHost from './components/ToastHost'
import UserMenu from './components/UserMenu'
import { CalendarIcon, LogoMark, MenuIcon, MoonIcon, RefreshIcon, SunIcon } from './components/icons'
import { MissionTabsProvider } from './contexts/missions'
import { MemoryBookProvider } from './contexts/memorybook'
import { NotificationsProvider } from './contexts/notifications'
import { applyDxTheme } from './lib/dxTheme'
import { KR_SESSIONS, US_SESSIONS, currentSession, endLabel, hhmm, sessionStatus } from './lib/marketSessions'
import { NAV_CHANGED_EVENT, canAccessPath, isAdminUser, resolvedNav } from './lib/navConfig'
import { STORAGE_KEYS, getString, setString } from './lib/storage'
import { isMobileNow, useIsMobile } from './lib/useIsMobile'
import { useWindowSizeGuard } from './lib/useWindowSizeGuard'
import { usePopover } from './lib/usePopover'
import Dashboard from './pages/Dashboard'
import './styles/tokens.css'
import './styles.css'

// 초기 번들 축소 — 랜딩(대시보드) 외 전 페이지 lazy 로드
const MissionControl = lazy(() => import('./pages/MissionControl'))
const History   = lazy(() => import('./pages/History'))
const Agents    = lazy(() => import('./pages/Agents'))
const Usage     = lazy(() => import('./pages/Usage'))
const Schedules = lazy(() => import('./pages/Schedules'))
const News      = lazy(() => import('./pages/News'))
const NewsFeed  = lazy(() => import('./pages/NewsFeed'))
const EconCalendar = lazy(() => import('./pages/EconCalendar'))
const Portfolio = lazy(() => import('./pages/Portfolio'))
const Assets    = lazy(() => import('./pages/Assets'))
const StudyBook = lazy(() => import('./pages/StudyBook'))
const Admin     = lazy(() => import('./pages/Admin'))

const LazyFallback = () => <LoadingOverlay label="불러오는 중…" delayMs={120} />

// ── Error Boundary ────────────────────────────────────────────────────────────

class ErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state = { error: null }
  static getDerivedStateFromError(error: Error) { return { error } }
  componentDidCatch(error: Error, info: { componentStack: string }) {
    console.error('[ErrorBoundary]', error, info)
  }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 32, color: '#ef4444', fontFamily: 'monospace', background: '#080c14', height: '100vh' }}>
          <p style={{ fontSize: 16, marginBottom: 8 }}>앱 오류 발생</p>
          <pre style={{ fontSize: 11, color: '#94a3b8', whiteSpace: 'pre-wrap' }}>
            {(this.state.error as Error).message}
          </pre>
          <button
            onClick={() => this.setState({ error: null })}
            style={{ marginTop: 16, padding: '8px 16px', cursor: 'pointer', background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', borderRadius: 6 }}
          >
            재시도
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

// ── Contexts ──────────────────────────────────────────────────────────────────

export const ThemeContext = createContext<{
  theme: 'dark' | 'light'
  toggleTheme: () => void
  brightness: number
  setBrightness: (n: number) => void
}>({ theme: 'dark', toggleTheme: () => {}, brightness: 50, setBrightness: () => {} })

export const ActiveMissionsContext = createContext<{
  runningAgents: Set<string>
  runningByTab: Map<string, { label: string; agents: string[] }>
  allAgents: AgentInfo[]
  setAgentRunning: (agent: string, running: boolean, tabId?: string, tabLabel?: string) => void
  clearTabAgents: (tabId: string) => void
}>({
  runningAgents: new Set(),
  runningByTab: new Map(),
  allAgents: [],
  setAgentRunning: () => {},
  clearTabAgents: () => {},
})

// ── Nav ───────────────────────────────────────────────────────────────────────
// 탭 목록·순서·표시 설정은 lib/navConfig.ts (ADMIN에서 편집).

// 월 달력 — CSS 변수 기반(라이트/다크 완벽 대응), 오늘 강조 + 이전/다음 달 이동
function MiniCalendar() {
  const today = new Date()
  const [view, setView] = useState(() => ({ y: today.getFullYear(), m: today.getMonth() }))
  const first = new Date(view.y, view.m, 1)
  const startDow = first.getDay()
  const daysInMonth = new Date(view.y, view.m + 1, 0).getDate()
  const cells: (number | null)[] = []
  for (let i = 0; i < startDow; i++) cells.push(null)
  for (let d = 1; d <= daysInMonth; d++) cells.push(d)
  while (cells.length % 7 !== 0) cells.push(null)
  const isToday = (d: number | null) =>
    d != null && view.y === today.getFullYear() && view.m === today.getMonth() && d === today.getDate()
  const shift = (delta: number) => setView((v) => {
    const m = v.m + delta
    if (m < 0) return { y: v.y - 1, m: 11 }
    if (m > 11) return { y: v.y + 1, m: 0 }
    return { y: v.y, m }
  })
  const navBtn: CSSProperties = {
    background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--txt)',
    borderRadius: 8, width: 30, height: 30, cursor: 'pointer', fontSize: 16, lineHeight: 1,
  }
  const WD = ['일', '월', '화', '수', '목', '금', '토']
  const dayColor = (i: number) => (i % 7 === 0 ? '#ef4444' : i % 7 === 6 ? '#3b82f6' : 'var(--txt)')
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
        <button style={navBtn} onClick={() => shift(-1)} aria-label="이전 달">‹</button>
        <span style={{ fontWeight: 800, color: 'var(--txt)', fontSize: 15 }}>{view.y}년 {view.m + 1}월</span>
        <button style={navBtn} onClick={() => shift(1)} aria-label="다음 달">›</button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2 }}>
        {WD.map((w, i) => (
          <div key={w} style={{ textAlign: 'center', fontSize: 11, fontWeight: 700, padding: '4px 0',
            color: i === 0 ? '#ef4444' : i === 6 ? '#3b82f6' : 'var(--txt-muted)' }}>{w}</div>
        ))}
        {cells.map((d, i) => (
          <div key={i} style={{
            textAlign: 'center', padding: '8px 0', fontSize: 12.5, borderRadius: 8,
            fontVariantNumeric: 'tabular-nums',
            color: d == null ? 'transparent' : isToday(d) ? '#fff' : dayColor(i),
            background: isToday(d) ? 'var(--accent)' : 'transparent',
            fontWeight: isToday(d) ? 800 : 400,
          }}>{d ?? ''}</div>
        ))}
      </div>
    </div>
  )
}

// 헤더 세계 시계 — 한국(KST) + 미국 동부(ET) 동시 표기, 1초 갱신
// 특정 타임존의 시/분/초 추출
function tzHMS(date: Date, tz: string): { h: number; m: number; s: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date)
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0)
  return { h: get('hour') % 12, m: get('minute'), s: get('second') }
}

// 아날로그(원형) 시계 — 해당 타임존 시각으로 시침/분침/초침 회전
function AnalogClock({ date, tz, size = 40 }: { date: Date; tz: string; size?: number }) {
  const { h, m, s } = tzHMS(date, tz)
  const c = size / 2
  const hand = (angleDeg: number, len: number, w: number, color: string) => {
    const rad = ((angleDeg - 90) * Math.PI) / 180
    return <line x1={c} y1={c} x2={c + len * Math.cos(rad)} y2={c + len * Math.sin(rad)} stroke={color} strokeWidth={w} strokeLinecap="round" />
  }
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ flexShrink: 0 }} aria-hidden>
      <circle cx={c} cy={c} r={c - 1.5} fill="var(--bg-card)" stroke="var(--border)" strokeWidth={1.5} />
      {Array.from({ length: 12 }).map((_, i) => {
        const a = ((i * 30 - 90) * Math.PI) / 180
        const r1 = c - 3
        const r2 = c - (i % 3 === 0 ? 6 : 4.5)
        return <line key={i} x1={c + r1 * Math.cos(a)} y1={c + r1 * Math.sin(a)} x2={c + r2 * Math.cos(a)} y2={c + r2 * Math.sin(a)} stroke="var(--txt-dim)" strokeWidth={i % 3 === 0 ? 1.4 : 0.7} />
      })}
      {hand(h * 30 + m * 0.5, c * 0.5, 2.2, 'var(--txt)')}
      {hand(m * 6 + s * 0.1, c * 0.72, 1.5, 'var(--txt)')}
      {hand(s * 6, c * 0.78, 0.9, 'var(--accent)')}
      <circle cx={c} cy={c} r={1.7} fill="var(--accent)" />
    </svg>
  )
}

// 한국·미국 시계 + 장 상태를 한 블록으로 — 헤더 높이(48px)에 맞춰 시계 26px, 2줄 정렬.
// 마우스 오버 시 세션 시간표 팝오버(증권 탭 장 상태 바와 동일 데이터) — 현재 세션 하이라이트.
function MarketClocks() {
  const [now, setNow] = useState(() => new Date())
  const [hover, setHover] = useState<'KR' | 'US' | null>(null)
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(id)
  }, [])

  const block = (market: 'KR' | 'US', tz: string, flag: string, et?: string) => {
    const sessions = market === 'KR' ? KR_SESSIONS : US_SESSIONS
    const st = sessionStatus(market, now)
    const cur = currentSession(market, sessions, now)
    const time = now.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: tz })
    const wd = now.toLocaleDateString('ko-KR', { weekday: 'short', timeZone: tz })
    return (
      <span style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 8, cursor: 'help' }}
        onMouseEnter={() => setHover(market)} onMouseLeave={() => setHover(null)}>
        <AnalogClock date={now} tz={tz} size={28} />
        <span style={{ display: 'flex', flexDirection: 'column', gap: 1, lineHeight: 1.15 }}>
          <span style={{ display: 'flex', alignItems: 'baseline', gap: 5 }}>
            <span style={{ fontSize: 13 }}>{flag}</span>
            <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--txt-dim)' }}>({wd})</span>
            <span style={{ fontVariantNumeric: 'tabular-nums', fontSize: 15, fontWeight: 800, color: 'var(--txt)', fontFamily: 'var(--font-mono, monospace)', letterSpacing: '0.3px' }}>{time}</span>
            {et && <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--txt-dim)' }}>{et}</span>}
          </span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span style={{ width: 6, height: 6, borderRadius: 3, background: st.c, boxShadow: st.live ? `0 0 5px ${st.c}` : 'none', flexShrink: 0 }} />
            <span style={{ fontSize: 10.5, color: st.c, fontWeight: 700 }}>{st.t}</span>
          </span>
        </span>

        {/* 세션 시간표 팝오버 — 현재 세션 행 하이라이트 (KST 기준) */}
        {hover === market && (
          <div className="fade-pop" style={{
            position: 'absolute', top: 'calc(100% + 12px)', left: '50%', transform: 'translateX(-50%)', zIndex: 1000,
            background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 12,
            padding: '10px 12px', boxShadow: '0 14px 40px rgba(0,0,0,0.4)', whiteSpace: 'nowrap', minWidth: 208,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 4px 8px', borderBottom: '1px solid var(--border)', marginBottom: 6 }}>
              <span style={{ width: 7, height: 7, borderRadius: 4, background: st.c, boxShadow: st.live ? `0 0 6px ${st.c}` : 'none' }} />
              <span style={{ fontSize: 12, fontWeight: 800, color: 'var(--txt)' }}>{market === 'KR' ? '국내장' : '미국장'} {st.t}</span>
              <span style={{ marginLeft: 'auto', fontSize: 9.5, color: 'var(--txt-dim)' }}>KST 기준</span>
            </div>
            {sessions.map((s) => {
              const active = cur === s.label
              return (
                <div key={s.label} style={{
                  display: 'flex', justifyContent: 'space-between', gap: 18, fontSize: 12, padding: '4px 8px',
                  borderRadius: 7,
                  background: active ? 'color-mix(in srgb, var(--accent) 14%, transparent)' : 'transparent',
                  color: active ? 'var(--txt)' : 'var(--txt-muted)', fontWeight: active ? 800 : 500,
                }}>
                  <span>{s.label}</span>
                  <span style={{ fontVariantNumeric: 'tabular-nums' }}>{hhmm(s.start)} ~ {endLabel(s.end)}</span>
                </div>
              )
            })}
            {market === 'US' && <div style={{ fontSize: 9.5, color: 'var(--txt-dim)', padding: '6px 4px 0' }}>EDT 하절기 · 데이마켓=주간거래</div>}
          </div>
        )}
      </span>
    )
  }

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
      {block('KR', 'Asia/Seoul', '🇰🇷')}
      {block('US', 'America/New_York', '🇺🇸', 'ET')}
    </div>
  )
}

// WMO weather_code → 아이콘·한글 라벨
function wmoWeather(code: number): { icon: string; label: string } {
  if (code === 0) return { icon: '☀️', label: '맑음' }
  if (code === 1) return { icon: '🌤️', label: '대체로 맑음' }
  if (code === 2) return { icon: '⛅', label: '부분 흐림' }
  if (code === 3) return { icon: '☁️', label: '흐림' }
  if (code === 45 || code === 48) return { icon: '🌫️', label: '안개' }
  if (code >= 51 && code <= 57) return { icon: '🌦️', label: '이슬비' }
  if (code >= 61 && code <= 67) return { icon: '🌧️', label: '비' }
  if (code >= 71 && code <= 77) return { icon: '🌨️', label: '눈' }
  if (code >= 80 && code <= 82) return { icon: '🌦️', label: '소나기' }
  if (code === 85 || code === 86) return { icon: '🌨️', label: '소나기성 눈' }
  if (code >= 95) return { icon: '⛈️', label: '뇌우' }
  return { icon: '🌡️', label: '—' }
}

// 헤더 날씨 칩 — 경기 화성시 동탄 현재 날씨 (Open-Meteo, 키 불필요, 10분 갱신)
const DONGTAN = { lat: 37.2008, lon: 127.0742, name: '동탄' }

// 강수량(mm/h) → 강도 라벨·색 (없음/약/보통/강)
function precipLevel(mm: number): { color: string; label: string } {
  if (mm <= 0) return { color: 'var(--border)', label: '없음' }
  if (mm < 1) return { color: '#93c5fd', label: '약한 비' }
  if (mm < 4) return { color: '#3b82f6', label: '보통 비' }
  return { color: '#1d4ed8', label: '강한 비' }
}

interface Hourly { time: string[]; temp: number[]; precip: number[]; prob: number[]; code: number[] }

function WeatherWidget() {
  const [wx, setWx] = useState<{ temp: number; code: number; hi?: number; lo?: number } | null>(null)
  const [hourly, setHourly] = useState<Hourly | null>(null)
  const [failed, setFailed] = useState(false)
  const { open, closing, wrapRef, openPop } = usePopover<HTMLSpanElement>()
  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const url = `https://api.open-meteo.com/v1/forecast?latitude=${DONGTAN.lat}&longitude=${DONGTAN.lon}`
          + '&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min'
          + '&hourly=temperature_2m,precipitation,precipitation_probability,weather_code'
          + '&timezone=Asia%2FSeoul&forecast_days=1'
        const r = await fetch(url)
        if (!r.ok) throw new Error(String(r.status))
        const d = await r.json()
        if (!alive) return
        setWx({
          temp: Math.round(d.current.temperature_2m),
          code: d.current.weather_code,
          hi: d.daily ? Math.round(d.daily.temperature_2m_max[0]) : undefined,
          lo: d.daily ? Math.round(d.daily.temperature_2m_min[0]) : undefined,
        })
        if (d.hourly) setHourly({
          time: d.hourly.time, temp: d.hourly.temperature_2m, precip: d.hourly.precipitation,
          prob: d.hourly.precipitation_probability, code: d.hourly.weather_code,
        })
        setFailed(false)
      } catch {
        if (alive) setFailed(true)
      }
    }
    load()
    const id = setInterval(load, 10 * 60 * 1000)
    return () => { alive = false; clearInterval(id) }
  }, [])
  if (!wx) return failed ? null : <span style={{ fontSize: 12, color: 'var(--txt-dim)' }}>날씨…</span>
  const w = wmoWeather(wx.code)
  const hilo = wx.hi != null ? ` · 최고 ${wx.hi}° 최저 ${wx.lo}°` : ''
  const curHour = new Date().getHours()
  const maxMm = hourly ? Math.max(0.1, ...hourly.precip.map((p) => p || 0)) : 1

  return (
    <span ref={wrapRef} onMouseEnter={openPop}
      style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 7, fontVariantNumeric: 'tabular-nums', cursor: 'help' }}>
      <span style={{ fontSize: 17 }}>{w.icon}</span>
      <span style={{ fontSize: 15, fontWeight: 800, color: 'var(--txt)' }}>{wx.temp}°</span>
      <span style={{ display: 'flex', flexDirection: 'column', gap: 1, lineHeight: 1.15 }}>
        <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--txt-muted)' }}>{DONGTAN.name}</span>
        <span style={{ fontSize: 10, color: 'var(--txt-dim)' }}>{w.label}</span>
      </span>

      {open && hourly && (
        <div className={`fade-pop${closing ? ' closing' : ''}`} style={{
          position: 'absolute', top: 'calc(100% + 10px)', left: '50%', transform: 'translateX(-50%)', zIndex: 1000,
          width: 420, background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 12,
          padding: '12px 14px', boxShadow: '0 16px 44px rgba(0,0,0,0.4)',
        }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 800, color: 'var(--txt)' }}>🌦️ {DONGTAN.name} · 오늘 시간대별</span>
            <span style={{ fontSize: 10.5, color: 'var(--txt-dim)' }}>기온 · 강수(mm)</span>
            <span style={{ marginLeft: 'auto', fontSize: 10, color: 'var(--txt-muted)' }}>최고 {wx.hi}° · 최저 {wx.lo}°</span>
          </div>
          <div style={{ display: 'flex', gap: 2, overflowX: 'auto', paddingBottom: 4 }}>
            {hourly.time.map((t, i) => {
              const hh = Number(t.slice(11, 13))
              const now = hh === curHour
              const mm = hourly.precip[i] || 0
              const lv = precipLevel(mm)
              const barH = mm > 0 ? Math.max(3, Math.round((mm / maxMm) * 34)) : 0
              return (
                <div key={t} title={`${hh}시 · ${Math.round(hourly.temp[i])}° · 강수 ${mm.toFixed(1)}mm (${lv.label}) · 확률 ${hourly.prob[i] ?? 0}%`}
                  style={{ flex: '0 0 30px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3,
                    padding: '3px 0', borderRadius: 7, background: now ? 'color-mix(in srgb, var(--accent) 16%, transparent)' : 'transparent' }}>
                  <span style={{ fontSize: 11, fontWeight: now ? 800 : 700, color: 'var(--txt)' }}>{Math.round(hourly.temp[i])}°</span>
                  <span style={{ fontSize: 8.5, color: (hourly.prob[i] ?? 0) > 0 ? '#60a5fa' : 'var(--txt-dim)' }}>{hourly.prob[i] ?? 0}%</span>
                  <div style={{ height: 36, display: 'flex', alignItems: 'flex-end' }}>
                    <div style={{ width: 9, height: barH, borderRadius: 2, background: lv.color, opacity: mm > 0 ? 1 : 0.4 }} />
                  </div>
                  <span style={{ fontSize: 9.5, fontWeight: now ? 800 : 500, color: now ? 'var(--accent-p)' : 'var(--txt-muted)' }}>{hh}</span>
                </div>
              )
            })}
          </div>
          <div style={{ display: 'flex', gap: 12, marginTop: 8, fontSize: 9.5, color: 'var(--txt-dim)' }}>
            {(['약한 비', '보통 비', '강한 비'] as const).map((lbl, i) => (
              <span key={lbl} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <span style={{ width: 8, height: 8, borderRadius: 2, background: ['#93c5fd', '#3b82f6', '#1d4ed8'][i] }} />{lbl}
              </span>
            ))}
            <span style={{ marginLeft: 'auto' }}>막대=강수량 · 숫자=강수확률</span>
          </div>
        </div>
      )}
    </span>
  )
}

// 헤더 날짜 칩 — 클릭 시 칩 아래 달력 드롭다운 (음영 없음, CSS 변수 테마)
function HeaderDate() {
  const { open, closing, wrapRef, openPop, requestClose } = usePopover<HTMLSpanElement>()
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  // 자정 넘어가도 날짜가 갱신되도록 1분마다 tick
  const [today, setToday] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setToday(new Date()), 60_000)
    return () => clearInterval(id)
  }, [])
  const dateStr = today.toLocaleDateString('ko-KR', {
    year: 'numeric', month: 'long', day: 'numeric', weekday: 'short',
  })
  const openCal = () => {
    if (open) { requestClose(); return }
    const r = btnRef.current?.getBoundingClientRect()
    if (r) setPos({ top: r.bottom + 8, right: Math.max(8, window.innerWidth - r.right) })
    openPop()
  }
  return (
    <span ref={wrapRef} style={{ display: 'inline-flex' }}>
      <button ref={btnRef} className="header-date" onClick={openCal} title="달력 보기">
        <CalendarIcon size={14} /> {dateStr}
      </button>
      {open && pos && (
        // 칩 바로 아래 드롭다운 — 알림창처럼 서서히 등장/소멸, 영역 밖 클릭 시 닫힘
        <div className={`fade-pop${closing ? ' closing' : ''}`} style={{ position: 'fixed', top: pos.top, right: pos.right, zIndex: 1000, width: 300,
          background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 12,
          padding: '14px 16px', boxShadow: '0 12px 40px rgba(0,0,0,0.35)' }}>
          <MiniCalendar />
        </div>
      )}
    </span>
  )
}

function NavContent() {
  const navigate = useNavigate()
  const location = useLocation()
  // ADMIN에서 탭 순서·표시를 바꾸면 즉시 반영
  const [items, setItems] = useState(() => resolvedNav())
  useEffect(() => {
    const h = () => setItems(resolvedNav())
    window.addEventListener(NAV_CHANGED_EVENT, h)
    window.addEventListener('storage', h)  // 다른 탭/창에서 변경 시
    return () => {
      window.removeEventListener(NAV_CHANGED_EVENT, h)
      window.removeEventListener('storage', h)
    }
  }, [])

  return (
    <div className="nav-content">
      <div className="nav-eyebrow">MENU</div>
      <List
        dataSource={items}
        keyExpr="id"
        displayExpr="text"
        selectedItemKeys={[location.pathname]}
        selectionMode="single"
        onItemClick={(e) => e.itemData && navigate(e.itemData.id)}
        itemRender={(item) => (
          <span style={{ fontSize: 13 }}>
            <i className={`dx-icon-${item.icon}`} style={{ marginRight: 8, fontSize: 14 }} />
            {item.text}
          </span>
        )}
      />
      {/* 계정 사용량(비용) 위젯 — 운영 정보라 관리자 계정에게만 표시 */}
      {isAdminUser() && <UsageWidget />}
    </div>
  )
}

// (구 krMarketStatus/usMarketStatus는 lib/marketSessions.ts의 sessionStatus로 대체 —
//  헤더 상태 라벨과 호버 시간표가 같은 세션 모델을 공유해 표기가 어긋나지 않는다)

// 화면 설정(테마·밝기) — 슬라이더를 팝오버로 정리해 헤더를 깔끔하게
function DisplayControl() {
  const { theme, toggleTheme, brightness, setBrightness } = useContext(ThemeContext)
  const { open, closing, wrapRef, toggle } = usePopover<HTMLDivElement>()
  return (
    <div ref={wrapRef} style={{ position: 'relative' }}>
      <button onClick={toggle} title="화면 설정 (테마·밝기)" className="icon-btn">
        {theme === 'dark' ? <MoonIcon /> : <SunIcon />}
      </button>
      {open && (
          <div className={`fade-pop${closing ? ' closing' : ''}`} style={{ position: 'absolute', top: 'calc(100% + 8px)', right: 0, zIndex: 1000, width: 210, background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 16px', boxShadow: '0 12px 40px rgba(0,0,0,0.35)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <span style={{ fontSize: 12, color: 'var(--txt-muted)', fontWeight: 600 }}>테마</span>
              <button onClick={toggleTheme} style={{ padding: '5px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer', borderRadius: 8, background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--txt)' }}>
                {theme === 'dark' ? '🌙 다크' : '☀ 라이트'}
              </button>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
              <span style={{ fontSize: 12, color: 'var(--txt-muted)', fontWeight: 600 }}>밝기</span>
              <span style={{ fontSize: 12, color: 'var(--txt-dim)', fontVariantNumeric: 'tabular-nums' }}>{brightness}</span>
            </div>
            <input type="range" min="0" max="100" value={brightness} onChange={(e) => setBrightness(Number(e.target.value))} className="brightness-slider" style={{ width: '100%' }} aria-label="화면 밝기" />
          </div>
      )}
    </div>
  )
}

// 계정 권한 라우트 가드 — 제한 계정이 URL 직접 진입해도 대시보드로 돌려보낸다.
// (탭 숨김은 resolvedNav가 담당하고, 이 가드는 우회 진입을 막는 2차 방어)
function Guard({ path, children }: { path: string; children: ReactNode }) {
  return canAccessPath(path) ? <>{children}</> : <Navigate to="/" replace />
}

function Layout() {
  // 모바일은 네비를 기본 접힘으로 시작 — 200px 사이드바가 본문을 짓누르는 것 방지
  const [opened, setOpened] = useState(() => !isMobileNow())
  const location = useLocation()
  const toggleNav = useCallback(() => setOpened((o) => !o), [])
  const isFullBleed = location.pathname === '/mission'
  const { theme, toggleTheme, brightness, setBrightness } = useContext(ThemeContext)
  const isMobile = useIsMobile()
  useWindowSizeGuard()  // 창 크기 90%~100% 범위로 제한 (모바일에선 내부에서 무시)
  // 모바일: 페이지 이동 시 오버레이 네비 자동 닫힘 (PC shrink 모드는 유지)
  useEffect(() => {
    if (isMobile) setOpened(false)
  }, [location.pathname, isMobile])
  // 브레이크포인트 전환(iPad 회전 등): 모바일→접힘, PC→펼침으로 리셋
  useEffect(() => {
    setOpened(!isMobile)
  }, [isMobile])
  // ADMIN 접근은 계정 권한(is_admin, 기본 sa)으로 제어 — 구 F12 3연타 reveal 대체.
  const admin = isAdminUser()

  return (
    <div className="app-layout">
      <div className="app-header">
        {/* 좌: 메뉴 + 로고 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flex: 1, minWidth: 0 }}>
          <button className="menu-btn icon-btn" onClick={toggleNav} aria-label="내비게이션 토글"><MenuIcon /></button>
          <span className="app-title"><LogoMark />MAESTRO</span>
        </div>
        {/* 중앙: 시계+장상태 · 날씨 · 날짜 — 모바일에선 미표시(헤더 오버플로 방지, 타이머도 정지) */}
        {!isMobile && (
          <div className="header-info" style={{ display: 'flex', alignItems: 'center', gap: 14, height: 38, padding: '0 14px', background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, flexShrink: 0 }}>
            <MarketClocks />
            <span style={{ width: 1, height: 26, background: 'var(--border)' }} />
            <WeatherWidget />
            <span style={{ width: 1, height: 26, background: 'var(--border)' }} />
            <HeaderDate />
          </div>
        )}
        {/* 우: 새로고침 · 알림함 · 화면설정 · 계정 메뉴 (모바일: 새로고침은 브라우저 제스처로 대체) */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 10, flex: 1, minWidth: 0 }}>
          {!isMobile && (
            <button onClick={() => window.location.reload()} title="새로고침 (코드 변경 반영 · 재시작 불필요)" aria-label="새로고침"
              className="icon-btn">
              <RefreshIcon />
            </button>
          )}
          <NotificationBell />
          <DisplayControl />
          <UserMenu />
        </div>
      </div>
      {/* 에이전트 실행 상태바 — 운영 정보라 관리자 계정에게만 표시 */}
      {admin && <AgentStatusBar />}
      {/* flex로 남은 공간을 채워 하단 티커가 statusbar 유무와 무관히 항상 바닥에 밀착 */}
      <div className="drawer-fill">
      <Drawer
        opened={opened}
        openedStateMode={isMobile ? 'overlap' : 'shrink'}
        position="left"
        revealMode="slide"
        component={NavContent}
        height="100%"
        animationEnabled={true}
        animationDuration={260}
        shading={isMobile}
        closeOnOutsideClick={isMobile}
        onOptionChanged={(e) => { if (e.name === 'opened' && e.value === false) setOpened(false) }}
      >
        {/* Drawer 직계 자식에 key를 두면 DevExtreme이 재배치한 DOM을 React가
            제거하려다 removeChild 오류 발생 — key는 React가 소유한 안쪽 래퍼에만. */}
        <div className={isFullBleed ? 'page-content-full' : 'page-content'}>
          <div key={location.pathname} className="route-anim">
            <Suspense fallback={<LazyFallback />}>
              <Routes>
                {/* 제한 계정(관리자 아님)은 대시보드·뉴스룸·경제 캘린더만 — 나머지는 Guard가 차단 */}
                <Route path="/"          element={<Dashboard />} />
                <Route path="/mission"   element={<Guard path="/mission"><MissionControl /></Guard>} />
                <Route path="/schedules" element={<Guard path="/schedules"><Schedules /></Guard>} />
                <Route path="/news"       element={<Guard path="/news"><News /></Guard>} />
                <Route path="/news-feed"  element={<NewsFeed />} />
                <Route path="/calendar"   element={<EconCalendar />} />
                <Route path="/portfolio" element={<Guard path="/portfolio"><Portfolio /></Guard>} />
                <Route path="/assets"    element={<Guard path="/assets"><Assets /></Guard>} />
                <Route path="/memory"    element={<Guard path="/memory"><StudyBook /></Guard>} />
                <Route path="/history"   element={<Guard path="/history"><History /></Guard>} />
                <Route path="/agents"    element={<Guard path="/agents"><Agents /></Guard>} />
                <Route path="/usage"     element={<Guard path="/usage"><Usage /></Guard>} />
                {/* ADMIN: 관리자 계정(is_admin, 기본 sa)만 — 비밀번호 잠금 없이 바로 진입 */}
                <Route path="/admin"     element={<Guard path="/admin"><Admin /></Guard>} />
              </Routes>
            </Suspense>
          </div>
        </div>
      </Drawer>
      </div>
      <MarketTicker />
      {/* 미션 히스토리 전역 검색 — 히스토리 탭이 없는 제한 계정에게는 비노출 */}
      {admin && <SearchPalette />}
      <ToastHost />
    </div>
  )
}

// ── Root ──────────────────────────────────────────────────────────────────────

export default function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const saved = getString(STORAGE_KEYS.theme)
    return (saved === 'light' ? 'light' : 'dark')
  })

  const [brightness, setBrightnessState] = useState<number>(() => {
    const saved = getString(STORAGE_KEYS.brightness)
    const n = saved ? Number(saved) : 50
    return isNaN(n) ? 50 : Math.min(100, Math.max(0, n))
  })

  // 에이전트 상태 (기존 호환 유지)
  const runningRef = useRef<Set<string>>(new Set())
  const [runningAgents, setRunningAgents] = useState<Set<string>>(new Set())

  // 외부발 미션(텔레그램·예약 등)의 활성 에이전트 — 8초 폴링으로 동기화.
  // 웹 탭 미션은 WS로 즉시 반영되고, 외부 미션은 이 폴링이 커버한다.
  // 백그라운드 탭에선 스킵(아무도 결과를 안 봄) — 복귀 순간 즉시 1회 실행해 따라잡는다.
  const [externalAgents, setExternalAgents] = useState<Set<string>>(new Set())
  useEffect(() => {
    let cancelled = false
    const poll = () => {
      if (document.hidden) return
      api.getActiveAgents()
        .then((r) => {
          if (cancelled) return
          const active = new Set(r.agents)
          setExternalAgents(active)
          // 스테일 정리 — WS 이벤트 유실로 안 비워진 실행상태를 백엔드 진실(active_agents)로 조정.
          // executor가 try/finally로 모든 에이전트를 해제하므로 active에 없으면 실제로 끝난 것.
          let tabChanged = false
          for (const [tabId, entry] of runningByTabRef.current) {
            const keep = entry.agents.filter((a) => active.has(a))
            if (keep.length !== entry.agents.length) {
              tabChanged = true
              if (keep.length === 0) runningByTabRef.current.delete(tabId)
              else runningByTabRef.current.set(tabId, { ...entry, agents: keep })
            }
          }
          if (tabChanged) setRunningByTab(new Map(runningByTabRef.current))
          let flatChanged = false
          for (const a of [...runningRef.current]) {
            if (!active.has(a)) { runningRef.current.delete(a); flatChanged = true }
          }
          if (flatChanged) setRunningAgents(new Set(runningRef.current))
        })
        .catch(() => {})
    }
    poll()
    const id = setInterval(poll, 8_000)
    const onVisible = () => { if (!document.hidden) poll() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  // 로컬(WS) + 외부(폴링) 합집합 — UI 전체가 이것을 소비
  const mergedRunningAgents = useMemo(
    () => new Set([...runningAgents, ...externalAgents]),
    [runningAgents, externalAgents],
  )

  // 탭별 에이전트 상태
  const runningByTabRef = useRef<Map<string, { label: string; agents: string[] }>>(new Map())
  const [runningByTab, setRunningByTab] = useState<Map<string, { label: string; agents: string[] }>>(new Map())

  // 전체 에이전트 목록 (마운트 시 1회 fetch)
  const [allAgents, setAllAgents] = useState<AgentInfo[]>([])
  useEffect(() => {
    api.listAgents().then(setAllAgents).catch(console.error)
  }, [])

  const toggleTheme = useCallback(() => {
    setTheme((t) => {
      const next = t === 'dark' ? 'light' : 'dark'
      setString(STORAGE_KEYS.theme, next)
      return next
    })
  }, [])

  const setBrightness = useCallback((n: number) => {
    const clamped = Math.min(100, Math.max(0, n))
    setBrightnessState(clamped)
    setString(STORAGE_KEYS.brightness, String(clamped))
  }, [])

  const setAgentRunning = useCallback((
    agent: string,
    running: boolean,
    tabId?: string,
    tabLabel?: string,
  ) => {
    // 기존 flat Set 업데이트
    if (running) {
      runningRef.current.add(agent)
    } else {
      runningRef.current.delete(agent)
    }
    setRunningAgents(new Set(runningRef.current))

    // 탭별 Map 업데이트
    if (tabId) {
      if (running) {
        const entry = runningByTabRef.current.get(tabId) ?? { label: tabLabel ?? tabId, agents: [] }
        if (!entry.agents.includes(agent)) {
          runningByTabRef.current.set(tabId, { label: tabLabel ?? entry.label, agents: [...entry.agents, agent] })
        }
      } else {
        const entry = runningByTabRef.current.get(tabId)
        if (entry) {
          const next = entry.agents.filter((a) => a !== agent)
          if (next.length === 0) {
            runningByTabRef.current.delete(tabId)
          } else {
            runningByTabRef.current.set(tabId, { ...entry, agents: next })
          }
        }
      }
      setRunningByTab(new Map(runningByTabRef.current))
    }
  }, [])

  // 탭의 모든 실행 에이전트 정리 — 미션 완료/실패/취소/WS 종료 시 호출.
  // agent_done 이벤트가 유실돼도 잔여 '실행 중' 표시가 남지 않게 한다(스테일 방지).
  const clearTabAgents = useCallback((tabId: string) => {
    if (!runningByTabRef.current.has(tabId)) return
    runningByTabRef.current.delete(tabId)
    setRunningByTab(new Map(runningByTabRef.current))
    const remain = new Set<string>()
    for (const e of runningByTabRef.current.values()) e.agents.forEach((a) => remain.add(a))
    runningRef.current = remain
    setRunningAgents(new Set(remain))
  }, [])

  // 밝기 적용 — 테마별로 체감이 자연스러운 좁은 범위만 사용.
  // 다크: ±25% (75~125), 라이트: ±12% (88~112, 흰 배경 클리핑/눈부심 방지). 50 = 원본.
  useEffect(() => {
    const range = theme === 'light' ? 12 : 25
    const pct = Math.round(100 + (brightness - 50) * (range / 50))
    document.documentElement.style.filter = pct !== 100 ? `brightness(${pct}%)` : ''
  }, [brightness, theme])

  // 테마 적용 — 앱 CSS 변수(data-theme) + DevExtreme 위젯 테마(달력·팝업·표·입력 등) 동시 전환
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
    applyDxTheme(theme)
  }, [theme])

  return (
    <ErrorBoundary>
      <ThemeContext.Provider value={{ theme, toggleTheme, brightness, setBrightness }}>
        <ActiveMissionsContext.Provider value={{ runningAgents: mergedRunningAgents, runningByTab, allAgents, setAgentRunning, clearTabAgents }}>
          <MissionTabsProvider>
            <MemoryBookProvider>
              <BrowserRouter>
                <NotificationsProvider>
                  <LoginGate>
                    <Layout />
                  </LoginGate>
                </NotificationsProvider>
              </BrowserRouter>
            </MemoryBookProvider>
          </MissionTabsProvider>
        </ActiveMissionsContext.Provider>
      </ThemeContext.Provider>
    </ErrorBoundary>
  )
}
