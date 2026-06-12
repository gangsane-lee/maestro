import { createContext, useCallback, useRef, useState, type ReactNode, type MutableRefObject } from 'react'
import { api } from '../api/client'
import { STORAGE_KEYS, getJSON, setJSON } from '../lib/storage'

// ── Constants ─────────────────────────────────────────────────────────────────

const MAX_HISTORY = 50
export const MAX_TABS = 8

// ── Types ─────────────────────────────────────────────────────────────────────

export type LogType =
  | 'input' | 'info' | 'dim' | 'phase'
  | 'running' | 'result_ok' | 'result_fail'
  | 'file' | 'error'

export interface LogEntry { id: number; type: LogType; text: string }

export interface AgentCard {
  task_id: string
  agent: string
  phase: number
  status: 'pending' | 'running' | 'ok' | 'fail'
  cost?: number
  duration_ms?: number
  streamText?: string
}

export interface MissionResult {
  success: boolean
  summary: string
  totalCost: number
}

// 백엔드 routes/missions.py의 exec_mode 4종과 1:1 (schemas.py 참고)
export type ExecMode = 'auto' | 'auto_edit' | 'plan' | 'ask'

export interface TabSession {
  tabId: string
  label: string
  prompt: string
  model: string
  effort: string
  running: boolean
  logs: LogEntry[]
  agents: AgentCard[]
  completedCount: number
  totalTasks: number
  totalCost: number
  missionId: string | null
  missionResult: MissionResult | null
  permissionLevel: 'default' | 'max'
  execMode: ExecMode
  missionDbIds: number[]
}

type LastMissionSettings = Pick<TabSession, 'model' | 'effort' | 'execMode' | 'permissionLevel'>

// ── Module-level sequences ────────────────────────────────────────────────────

let _seq = 0
let _tabSeq = 0

// ── Last-settings persistence ─────────────────────────────────────────────────

// 사용자 설정 4종이 실제로 바뀐 patch에서만 저장 — 새 탭/앱 재시작 시 기본값으로 재사용
const SETTING_KEYS = ['model', 'effort', 'execMode', 'permissionLevel'] as const

function saveLastSettingsIfChanged(prev: TabSession, patch: Partial<TabSession>, next: TabSession) {
  if (!SETTING_KEYS.some((k) => patch[k] !== undefined && patch[k] !== prev[k])) return
  setJSON<LastMissionSettings>(STORAGE_KEYS.lastMissionSettings, {
    model: next.model,
    effort: next.effort,
    execMode: next.execMode,
    permissionLevel: next.permissionLevel,
  })
}

// ── Helpers ───────────────────────────────────────────────────────────────────

export function mkLog(type: LogType, text: string): LogEntry {
  return { id: _seq++, type, text }
}

export function createNewTab(): TabSession {
  // 마지막 사용 설정을 새 탭 기본값으로 — 앱 재시작 후 첫 탭에도 적용됨
  const last = getJSON<Partial<LastMissionSettings>>(STORAGE_KEYS.lastMissionSettings, {})
  return {
    tabId: crypto.randomUUID(),
    label: `탭 ${++_tabSeq}`,
    prompt: '',
    model: last.model ?? 'claude-opus-4-7',
    effort: last.effort ?? 'max',
    running: false,
    logs: [],
    agents: [],
    completedCount: 0,
    totalTasks: 0,
    totalCost: 0,
    missionId: null,
    missionResult: null,
    permissionLevel: last.permissionLevel ?? 'default',
    execMode: last.execMode ?? 'auto_edit',
    missionDbIds: [],
  }
}

export function loadHistory(): string[] {
  const arr = getJSON<string[]>(STORAGE_KEYS.promptHistory, [])
  return Array.isArray(arr) ? arr : []
}

export function pushHistory(text: string) {
  if (!text.trim()) return
  const stored = loadHistory()
  const next = [text, ...stored.filter((s) => s !== text)].slice(0, MAX_HISTORY)
  setJSON(STORAGE_KEYS.promptHistory, next)
}

// ── Context ───────────────────────────────────────────────────────────────────

interface MissionTabsContextValue {
  tabs: TabSession[]
  activeTabId: string
  setActiveTabId: (id: string) => void
  patchTab: (
    tabId: string,
    patch: Partial<TabSession> | ((t: TabSession) => Partial<TabSession>),
  ) => void
  addTab: () => void
  closeTab: (tabId: string) => void
  disconnectRefs: MutableRefObject<Map<string, () => void>>
}

export const MissionTabsContext = createContext<MissionTabsContextValue>({
  tabs: [],
  activeTabId: '',
  setActiveTabId: () => {},
  patchTab: () => {},
  addTab: () => {},
  closeTab: () => {},
  disconnectRefs: { current: new Map() },
})

// ── Provider ──────────────────────────────────────────────────────────────────

export function MissionTabsProvider({ children }: { children: ReactNode }) {
  const [tabs, setTabs] = useState<TabSession[]>(() => {
    _tabSeq = 0
    const t = createNewTab()
    return [t]
  })
  const [activeTabId, setActiveTabId] = useState<string>(() => {
    // 초기값은 빈 문자열; 첫 render 후 tabs[0].tabId로 동기화
    return ''
  })
  const disconnectRefs = useRef<Map<string, () => void>>(new Map())

  // init activeTabId once
  const setActiveTabIdSafe = useCallback((id: string) => {
    setActiveTabId(id)
  }, [])

  // 초기화 시 첫 탭 ID 설정
  const resolvedActiveTabId = activeTabId || tabs[0]?.tabId || ''

  const patchTab = useCallback((
    tabId: string,
    patch: Partial<TabSession> | ((t: TabSession) => Partial<TabSession>),
  ) => {
    setTabs((prev) =>
      prev.map((t) => {
        if (t.tabId !== tabId) return t
        const p = typeof patch === 'function' ? patch(t) : patch
        const next = { ...t, ...p }
        saveLastSettingsIfChanged(t, p, next)
        return next
      }),
    )
  }, [])

  const addTab = useCallback(() => {
    setTabs((prev) => {
      if (prev.length >= MAX_TABS) return prev
      const tab = createNewTab()
      setActiveTabId(tab.tabId)
      return [...prev, tab]
    })
  }, [])

  const closeTab = useCallback((tabId: string) => {
    disconnectRefs.current.get(tabId)?.()
    disconnectRefs.current.delete(tabId)

    setTabs((prev) => {
      const tab = prev.find((t) => t.tabId === tabId)
      if (tab?.running && tab.missionId) {
        api.cancelMission(tab.missionId).catch(() => {})
      }

      const next = prev.filter((t) => t.tabId !== tabId)
      if (next.length === 0) {
        const fresh = createNewTab()
        setActiveTabId(fresh.tabId)
        return [fresh]
      }

      setActiveTabId((cur) => {
        if (cur !== tabId) return cur
        const idx = prev.findIndex((t) => t.tabId === tabId)
        return (next[Math.max(0, idx - 1)] ?? next[0]).tabId
      })
      return next
    })
  }, [])

  return (
    <MissionTabsContext.Provider value={{
      tabs,
      activeTabId: resolvedActiveTabId,
      setActiveTabId: setActiveTabIdSafe,
      patchTab,
      addTab,
      closeTab,
      disconnectRefs,
    }}>
      {children}
    </MissionTabsContext.Provider>
  )
}
