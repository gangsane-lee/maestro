import Drawer from 'devextreme-react/drawer'
import List from 'devextreme-react/list'
import { Component, createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { BrowserRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { api, type AgentInfo } from './api/client'
import AgentStatusBar from './components/AgentStatusBar'
import SearchPalette from './components/SearchPalette'
import UsageWidget from './components/UsageWidget'
import { MissionTabsProvider } from './contexts/missions'
import { STORAGE_KEYS, getString, setString } from './lib/storage'
import Dashboard from './pages/Dashboard'
import MissionControl from './pages/MissionControl'
import './styles/tokens.css'
import './styles.css'

const History   = lazy(() => import('./pages/History'))
const Agents    = lazy(() => import('./pages/Agents'))
const Usage     = lazy(() => import('./pages/Usage'))
const Schedules = lazy(() => import('./pages/Schedules'))
const News      = lazy(() => import('./pages/News'))
const Portfolio = lazy(() => import('./pages/Portfolio'))
const Admin     = lazy(() => import('./pages/Admin'))

const LazyFallback = () => (
  <div style={{ padding: 24, color: 'var(--txt-muted)', fontSize: 12 }}>로딩 중...</div>
)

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
}>({
  runningAgents: new Set(),
  runningByTab: new Map(),
  allAgents: [],
  setAgentRunning: () => {},
})

// ── Nav ───────────────────────────────────────────────────────────────────────

const NAV_ITEMS = [
  { id: '/',          text: '대시보드', icon: 'home' },
  { id: '/mission',   text: '명령 입력창', icon: 'message' },
  { id: '/schedules', text: '예약 미션', icon: 'event' },
  { id: '/news',       text: '뉴스 브리핑', icon: 'doc' },
  { id: '/portfolio', text: '증권',  icon: 'chart' },
  { id: '/history',   text: '히스토리',  icon: 'clock' },
  { id: '/agents',    text: '에이전트', icon: 'group' },
  { id: '/usage',     text: '비용 현황', icon: 'chart' },
  { id: '/admin',     text: 'ADMIN',     icon: 'preferences' },
]

function NavContent() {
  const navigate = useNavigate()
  const location = useLocation()

  return (
    <div className="nav-content">
      <div className="nav-header">
        <span className="nav-logo">MAESTRO</span>
      </div>
      <List
        dataSource={NAV_ITEMS}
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
      <UsageWidget />
    </div>
  )
}

function Layout() {
  const [opened, setOpened] = useState(true)
  const location = useLocation()
  const toggleNav = useCallback(() => setOpened((o) => !o), [])
  const isFullBleed = location.pathname === '/mission'
  const { theme, toggleTheme, brightness, setBrightness } = useContext(ThemeContext)

  return (
    <div className="app-layout">
      <div className="app-header">
        <button className="menu-btn" onClick={toggleNav} aria-label="내비게이션 토글">☰</button>
        <span className="app-title">⚡ MAESTRO</span>
        <span style={{ fontSize: 10, color: 'var(--txt-dim)', marginLeft: 8, letterSpacing: '0.3px' }} title="단축키">
          Ctrl+/ 검색 · Ctrl+K 명령 · Ctrl+T 새 탭
        </span>
        <div className="brightness-control">
          <span className="brightness-icon" aria-hidden="true">☀</span>
          <input
            type="range"
            min="0"
            max="100"
            value={brightness}
            onChange={(e) => setBrightness(Number(e.target.value))}
            className="brightness-slider"
            title={`밝기: ${brightness}`}
            aria-label="화면 밝기"
          />
          <span className="brightness-val">{brightness}</span>
        </div>
        <button
          className="theme-toggle-btn"
          onClick={toggleTheme}
          title={theme === 'dark' ? '라이트 모드' : '다크 모드'}
          aria-label={theme === 'dark' ? '라이트 모드로 전환' : '다크 모드로 전환'}
        >
          {theme === 'dark' ? '☀' : '🌙'}
        </button>
      </div>
      <AgentStatusBar />
      <Drawer
        opened={opened}
        openedStateMode="shrink"
        position="left"
        revealMode="slide"
        component={NavContent}
        height="calc(100vh - 80px)"
      >
        {/* Drawer 직계 자식에 key를 두면 DevExtreme이 재배치한 DOM을 React가
            제거하려다 removeChild 오류 발생 — key는 React가 소유한 안쪽 래퍼에만. */}
        <div className={isFullBleed ? 'page-content-full' : 'page-content'}>
          <div key={location.pathname} className="route-anim">
            <Suspense fallback={<LazyFallback />}>
              <Routes>
                <Route path="/"          element={<Dashboard />} />
                <Route path="/mission"   element={<MissionControl />} />
                <Route path="/schedules" element={<Schedules />} />
                <Route path="/news"       element={<News />} />
                <Route path="/portfolio" element={<Portfolio />} />
                <Route path="/history"   element={<History />} />
                <Route path="/agents"    element={<Agents />} />
                <Route path="/usage"     element={<Usage />} />
                <Route path="/admin"     element={<Admin />} />
              </Routes>
            </Suspense>
          </div>
        </div>
      </Drawer>
      <SearchPalette />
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

  // 외부발 미션(텔레그램·예약 등)의 활성 에이전트 — 10초 폴링으로 동기화.
  // 웹 탭 미션은 WS로 즉시 반영되고, 외부 미션은 이 폴링이 커버한다.
  const [externalAgents, setExternalAgents] = useState<Set<string>>(new Set())
  useEffect(() => {
    let cancelled = false
    const poll = () => {
      api.getActiveAgents()
        .then((r) => { if (!cancelled) setExternalAgents(new Set(r.agents)) })
        .catch(() => {})
    }
    poll()
    const id = setInterval(poll, 10_000)
    return () => { cancelled = true; clearInterval(id) }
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

  // 밝기 적용 — 테마별로 체감이 자연스러운 좁은 범위만 사용.
  // 다크: ±25% (75~125), 라이트: ±12% (88~112, 흰 배경 클리핑/눈부심 방지). 50 = 원본.
  useEffect(() => {
    const range = theme === 'light' ? 12 : 25
    const pct = Math.round(100 + (brightness - 50) * (range / 50))
    document.documentElement.style.filter = pct !== 100 ? `brightness(${pct}%)` : ''
  }, [brightness, theme])

  // 테마 적용
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
  }, [theme])

  return (
    <ErrorBoundary>
      <ThemeContext.Provider value={{ theme, toggleTheme, brightness, setBrightness }}>
        <ActiveMissionsContext.Provider value={{ runningAgents: mergedRunningAgents, runningByTab, allAgents, setAgentRunning }}>
          <MissionTabsProvider>
            <BrowserRouter>
              <Layout />
            </BrowserRouter>
          </MissionTabsProvider>
        </ActiveMissionsContext.Provider>
      </ThemeContext.Provider>
    </ErrorBoundary>
  )
}
