import { createContext, useCallback, useState, type ReactNode } from 'react'
import { api, type StudyEntryDraft } from '../api/client'

// 메모리북 — 탭은 "입력/분석"만 병렬화한다(탭별 독립 입력·분석 진행).
// 저장된 데이터는 탭으로 분리하지 않고 모두 통합되어 한 책으로 조회된다.
// 분석은 앱 레벨 Context에서 돌아, 다른 탭(메인 탭)에 갔다 와도 진행/결과가 유지된다.

interface MBImage { path: string; name: string }
interface Cap {
  raw: string
  images: MBImage[]
  drafts: StudyEntryDraft[] | null
  analyzing: boolean
  analyzeStartedAt: number | null
}
const emptyCap = (): Cap => ({ raw: '', images: [], drafts: null, analyzing: false, analyzeStartedAt: null })

export interface MemoryBookState {
  // 입력 탭
  tabs: string[]
  activeTab: string
  setActiveTab: (t: string) => void
  addTab: () => void
  closeTab: (t: string) => void
  // 활성 탭의 입력/분석 상태
  raw: string
  setRaw: (s: string) => void
  images: MBImage[]
  uploading: boolean
  uploadFiles: (files: File[]) => Promise<void>
  removeImage: (i: number) => void
  drafts: StudyEntryDraft[] | null
  patchDraft: (i: number, p: Partial<StudyEntryDraft>) => void
  removeDraft: (i: number) => void
  clearDrafts: () => void
  analyzing: boolean
  analyzeStartedAt: number | null
  analyze: () => Promise<void>
  saveDrafts: () => Promise<boolean>
  // 공통
  saving: boolean
  error: string | null
  setError: (e: string | null) => void
  savedTick: number
  // 탭별 분석 진행 여부(탭 바 표시용)
  analyzingTabs: string[]
}

export const MemoryBookContext = createContext<MemoryBookState>({} as MemoryBookState)

const TABS_KEY = 'memorybook_input_tabs'

export function MemoryBookProvider({ children }: { children: ReactNode }) {
  const [tabs, setTabs] = useState<string[]>(() => {
    try { const t = JSON.parse(localStorage.getItem(TABS_KEY) || '[]'); return Array.isArray(t) && t.length ? t : ['메모 1'] } catch { return ['메모 1'] }
  })
  const [activeTab, setActiveTab] = useState<string>(() => {
    try { const t = JSON.parse(localStorage.getItem(TABS_KEY) || '[]'); return Array.isArray(t) && t.length ? t[0] : '메모 1' } catch { return '메모 1' }
  })
  const [caps, setCaps] = useState<Record<string, Cap>>(() => ({ [activeTab]: emptyCap() }))
  const [uploading, setUploading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [savedTick, setSavedTick] = useState(0)

  const cur = caps[activeTab] ?? emptyCap()
  const patchCap = useCallback((tab: string, p: Partial<Cap>) =>
    setCaps((c) => ({ ...c, [tab]: { ...(c[tab] ?? emptyCap()), ...p } })), [])

  const persistTabs = (list: string[]) => { try { localStorage.setItem(TABS_KEY, JSON.stringify(list)) } catch { /* ignore */ } }

  const addTab = useCallback(() => {
    setTabs((prev) => {
      let n = prev.length + 1
      let name = `메모 ${n}`
      while (prev.includes(name)) { n += 1; name = `메모 ${n}` }
      const next = [...prev, name]
      persistTabs(next)
      setCaps((c) => ({ ...c, [name]: emptyCap() }))
      setActiveTab(name)
      return next
    })
  }, [])
  const closeTab = useCallback((t: string) => {
    setTabs((prev) => {
      if (prev.length <= 1) return prev
      const next = prev.filter((x) => x !== t)
      persistTabs(next)
      setCaps((c) => { const cc = { ...c }; delete cc[t]; return cc })
      setActiveTab((a) => (a === t ? next[0] : a))
      return next
    })
  }, [])

  const setRaw = useCallback((s: string) => patchCap(activeTab, { raw: s }), [activeTab, patchCap])
  const uploadFiles = useCallback(async (files: File[]) => {
    const arr = files.filter((f) => f.type.startsWith('image/'))
    if (arr.length === 0) return
    const tab = activeTab
    setUploading(true); setError(null)
    try {
      const ups = await Promise.all(arr.map((f) => api.uploadStudyImage(f, f.name || 'clip.png')))
      setCaps((c) => ({ ...c, [tab]: { ...(c[tab] ?? emptyCap()), images: [...(c[tab]?.images ?? []), ...ups] } }))
    } catch (e) { setError(String(e)) } finally { setUploading(false) }
  }, [activeTab])
  const removeImage = useCallback((i: number) =>
    setCaps((c) => ({ ...c, [activeTab]: { ...(c[activeTab] ?? emptyCap()), images: (c[activeTab]?.images ?? []).filter((_, j) => j !== i) } })), [activeTab])
  const patchDraft = useCallback((i: number, p: Partial<StudyEntryDraft>) =>
    setCaps((c) => { const cap = c[activeTab] ?? emptyCap(); if (!cap.drafts) return c; return { ...c, [activeTab]: { ...cap, drafts: cap.drafts.map((d, j) => (j === i ? { ...d, ...p } : d)) } } }), [activeTab])
  const removeDraft = useCallback((i: number) =>
    setCaps((c) => { const cap = c[activeTab] ?? emptyCap(); if (!cap.drafts) return c; return { ...c, [activeTab]: { ...cap, drafts: cap.drafts.filter((_, j) => j !== i) } } }), [activeTab])
  const clearDrafts = useCallback(() => patchCap(activeTab, { drafts: null }), [activeTab, patchCap])

  const analyze = useCallback(async () => {
    const tab = activeTab
    const cap = caps[tab] ?? emptyCap()
    if ((!cap.raw.trim() && cap.images.length === 0) || cap.analyzing) return
    patchCap(tab, { analyzing: true, analyzeStartedAt: Date.now() }); setError(null)
    try {
      const r = await api.analyzeStudy(cap.raw.trim(), cap.images.map((i) => i.path))
      patchCap(tab, { drafts: r.entries })
    } catch (e) { setError(String(e).replace(/^Error:\s*/, '')) } finally { patchCap(tab, { analyzing: false, analyzeStartedAt: null }) }
  }, [activeTab, caps, patchCap])

  const saveDrafts = useCallback(async (): Promise<boolean> => {
    const tab = activeTab
    const cap = caps[tab] ?? emptyCap()
    if (!cap.drafts || cap.drafts.length === 0 || saving) return false
    setSaving(true); setError(null)
    try {
      await api.saveStudyNote(cap.raw.trim(), cap.drafts, '기본')  // 데이터는 통합 저장(탭 분리 안 함)
      patchCap(tab, { raw: '', images: [], drafts: null })
      setSavedTick((t) => t + 1)
      return true
    } catch (e) { setError(String(e)); return false } finally { setSaving(false) }
  }, [activeTab, caps, saving, patchCap])

  const analyzingTabs = tabs.filter((t) => caps[t]?.analyzing)

  return (
    <MemoryBookContext.Provider value={{
      tabs, activeTab, setActiveTab, addTab, closeTab,
      raw: cur.raw, setRaw, images: cur.images, uploading, uploadFiles, removeImage,
      drafts: cur.drafts, patchDraft, removeDraft, clearDrafts,
      analyzing: cur.analyzing, analyzeStartedAt: cur.analyzeStartedAt, analyze, saveDrafts,
      saving, error, setError, savedTick, analyzingTabs,
    }}>
      {children}
    </MemoryBookContext.Provider>
  )
}
