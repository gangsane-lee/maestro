import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { ActiveMissionsContext } from '../App'
import { api, connectMissionWs, WsEvent } from '../api/client'
import MarkdownView from '../components/MarkdownView'
import {
  MissionTabsContext,
  loadHistory,
  mkLog,
  pushHistory,
  MAX_TABS,
  type AgentCard,
  type ExecMode,
  type LogEntry,
  type LogType,
  type TabSession,
} from '../contexts/missions'
import {
  SLASH_COMMANDS,
  useMissionDropdown,
} from '../features/mission/useMissionDropdown'
import { loadTemplates, saveTemplates } from '../lib/storage'

// ── Constants ────────────────────────────────────────────────────────────────

const MODEL_OPTIONS = [
  { label: '자동 (기본 Opus 4.8)', value: '' },   // 비우면 백엔드가 MODEL_MAP(전부 Opus 4.8) 사용
  { label: 'Opus 4.8',   value: 'claude-opus-4-8' },
  { label: 'Sonnet 4.6', value: 'claude-sonnet-4-6' },
  { label: 'Haiku 4.5',  value: 'claude-haiku-4-5-20251001' },
]

const EFFORT_OPTIONS = [
  { label: 'Balanced',  value: 'balanced' },
  { label: 'Thorough',  value: 'thorough' },
  { label: 'Max',       value: 'max' },
  { label: 'X-High',    value: 'xhigh' },
  { label: 'Ultracode', value: 'ultracode' },
]

// ko: Shift+Tab 모드 전환 시 로그 안내용 한국어 명칭
const EXEC_MODES: { value: ExecMode; icon: string; label: string; ko: string }[] = [
  { value: 'auto',      icon: '🚀', label: 'Full Auto', ko: '완전 자동 모드' },
  { value: 'auto_edit', icon: '⚡', label: 'Edit Auto', ko: '자동 편집 모드' },
  { value: 'plan',      icon: '📋', label: 'Plan',      ko: '계획 모드' },
  { value: 'ask',       icon: '💬', label: 'Ask',       ko: '질문 모드' },
]

const LINE_H = 20

// ── Helpers ──────────────────────────────────────────────────────────────────

// 창이 백그라운드일 때만 데스크톱 알림 — 클릭하면 MAESTRO 창으로 복귀
function notifyDesktop(title: string, body: string) {
  if (typeof Notification === 'undefined' || document.hasFocus()) return
  const show = () => {
    const n = new Notification(title, {
      body: body.slice(0, 180),
      icon: '/favicon.png',
      tag: 'maestro-mission', // 연속 완료 시 최신 알림으로 교체 (스팸 방지)
    })
    n.onclick = () => { window.focus(); n.close() }
  }
  if (Notification.permission === 'granted') {
    show()
  } else if (Notification.permission === 'default') {
    Notification.requestPermission().then((p) => { if (p === 'granted') show() })
  }
}

// 결과 전문 구성 — 텔레그램 _compose_final_text와 동일 정책.
// 단일 성공 결과=본문 전체 / 멀티=요약+최종 산출물 / 실패=마지막 본문(원인 확인)
const RESULT_DISPLAY_MAX = 60_000
function composeFinalText(
  results: { agent: string; success: boolean; content: string }[],
  summary: string,
): string {
  const ok = results.filter((r) => r.success && r.content.trim())
  let body: string
  if (ok.length === 0) {
    const last = [...results].reverse().find((r) => r.content.trim())
    body = last?.content.trim() || summary
  } else if (ok.length === 1) {
    body = ok[ok.length - 1].content.trim()
  } else {
    const final = ok[ok.length - 1]
    body = summary
      ? `${summary}\n\n━━ 최종 산출물 (${final.agent}) ━━\n\n${final.content.trim()}`
      : final.content.trim()
  }
  if (body.length > RESULT_DISPLAY_MAX) {
    body = body.slice(0, RESULT_DISPLAY_MAX) + '\n\n…(이하 생략 — 전체는 히스토리/리포트 파일 참조)'
  }
  return body || summary
}

// 완료 후 상세 API에서 결과 전문을 가져와 결과 배너의 요약을 교체
const _fetchedResults = new Set<string>()
function fetchFullResult(
  tabId: string,
  dbId: number,
  summary: string,
  patchTab: (id: string, p: Partial<TabSession> | ((t: TabSession) => Partial<TabSession>)) => void,
) {
  const key = `${tabId}:${dbId}`
  if (_fetchedResults.has(key)) return
  _fetchedResults.add(key)
  api.getMission(dbId)
    .then((detail) => {
      const full = composeFinalText(detail.results ?? [], summary)
      if (!full) return
      patchTab(tabId, (t) => (
        t.missionResult ? { missionResult: { ...t.missionResult, summary: full } } : {}
      ))
    })
    .catch(() => {}) // 실패 시 기존 요약 유지
}

// 완료 차임 — 성공은 3음 상승 아르페지오, 실패는 2음 하강. 외부 에셋 없이 WebAudio.
function playChime(success: boolean) {
  try {
    const ctx = new AudioContext()
    const notes = success ? [523.25, 659.25, 783.99] : [392, 311.13]
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = freq
      const t = ctx.currentTime + i * 0.13
      gain.gain.setValueAtTime(0, t)
      gain.gain.linearRampToValueAtTime(0.055, t + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.5)
      osc.connect(gain).connect(ctx.destination)
      osc.start(t)
      osc.stop(t + 0.55)
    })
    setTimeout(() => ctx.close().catch(() => {}), 1500)
  } catch { /* 오디오 불가 환경 — 무시 */ }
}

const LOG_VAR: Record<LogType, string> = {
  input:       'var(--accent)',
  info:        'var(--txt-muted)',
  dim:         'var(--mc-log-dim)',
  phase:       'var(--mc-log-phase)',
  running:     'var(--mc-running)',
  result_ok:   'var(--success)',
  result_fail: 'var(--error)',
  file:        '#38bdf8',
  error:       'var(--error)',
}

// ── Sub-components ───────────────────────────────────────────────────────────

type DotStatus = 'idle' | 'running' | 'ok' | 'fail' | 'pending'

function PulseDot({ status }: { status: DotStatus }) {
  const color =
    status === 'running' ? 'var(--mc-running)' :
    status === 'ok'      ? 'var(--success)' :
    status === 'fail'    ? 'var(--error)' : 'var(--txt-dim)'
  return (
    <span style={{
      display: 'inline-block',
      width: 6, height: 6, borderRadius: '50%',
      background: color, flexShrink: 0,
      boxShadow: status === 'running' ? `0 0 6px ${color}` : 'none',
      animation: status === 'running' ? 'agentPulse 1.4s ease-in-out infinite' : 'none',
    }} />
  )
}

// ── Main component ───────────────────────────────────────────────────────────

export default function MissionControl() {
  const navigate = useNavigate()
  const { setAgentRunning, clearTabAgents } = useContext(ActiveMissionsContext)

  // ── Tab state (from context — persists across navigation) ──────────────────
  const {
    tabs, activeTabId, setActiveTabId,
    patchTab, addTab, openPrefillTab, closeTab,
    disconnectRefs,
  } = useContext(MissionTabsContext)

  // ── UI refs ────────────────────────────────────────────────────────────────
  const logEndRef      = useRef<HTMLDivElement>(null)
  const terminalRef    = useRef<HTMLDivElement>(null)
  const textareaRef    = useRef<HTMLTextAreaElement>(null)
  const historyIdxRef  = useRef<number>(-1)
  const savedPromptRef = useRef<string>('')

  const { dd, updateFromInput, moveSel, close: closeDd, openSlashPalette } = useMissionDropdown()

  // 결과 전문 "크게 보기" 모달
  const [bigView, setBigView] = useState(false)

  // ── Derived ────────────────────────────────────────────────────────────────
  const activeTab = useMemo(
    () => tabs.find((t) => t.tabId === activeTabId) ?? tabs[0],
    [tabs, activeTabId],
  )

  // ── Effects ────────────────────────────────────────────────────────────────
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [activeTab?.logs])

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    const maxH = LINE_H * 1.5 * 6
    const clampedH = Math.min(el.scrollHeight, maxH)
    el.style.height = `${clampedH}px`
    el.style.overflowY = el.scrollHeight > maxH ? 'auto' : 'hidden'
  }, [activeTab?.prompt, activeTabId])

  useEffect(() => {
    historyIdxRef.current = -1
    savedPromptRef.current = ''
    closeDd()
  }, [activeTabId, closeDd])

  // ── Global keyboard shortcuts ────────────────────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      if (!mod) return

      // Ctrl+T → 새 탭
      if (e.key.toLowerCase() === 't' && !e.shiftKey) {
        e.preventDefault()
        addTab()
        return
      }
      // Ctrl+W → 현재 탭 닫기 (단일 탭이면 무시)
      if (e.key.toLowerCase() === 'w' && !e.shiftKey) {
        e.preventDefault()
        if (tabs.length > 1) closeTab(activeTabId)
        return
      }
      // Ctrl+Tab / Ctrl+Shift+Tab → 탭 순환
      if (e.key === 'Tab') {
        e.preventDefault()
        const idx = tabs.findIndex((t) => t.tabId === activeTabId)
        if (idx === -1 || tabs.length < 2) return
        const next = e.shiftKey
          ? (idx - 1 + tabs.length) % tabs.length
          : (idx + 1) % tabs.length
        setActiveTabId(tabs[next].tabId)
        return
      }
      // Ctrl+L → 현재 탭 로그 클리어
      if (e.key.toLowerCase() === 'l') {
        e.preventDefault()
        patchTab(activeTabId, {
          logs: [], agents: [], completedCount: 0, totalTasks: 0, totalCost: 0, missionResult: null,
        })
        return
      }
      // Ctrl+K → 슬래시 명령 팔레트 열기 + 입력창 포커스
      if (e.key.toLowerCase() === 'k' && !e.shiftKey) {
        e.preventDefault()
        textareaRef.current?.focus()
        openSlashPalette()
        return
      }
      // Ctrl+Shift+S → 현재 입력을 템플릿으로 저장
      if (e.key.toLowerCase() === 's' && e.shiftKey) {
        e.preventDefault()
        const cur = tabs.find((t) => t.tabId === activeTabId)
        const prompt = cur?.prompt.trim()
        if (!prompt) return
        const label = window.prompt('템플릿 이름을 입력하세요:', prompt.slice(0, 30))
        if (!label) return
        const tpls = loadTemplates()
        tpls.unshift({
          id: crypto.randomUUID(),
          label: label.slice(0, 60),
          prompt,
          createdAt: Date.now(),
        })
        saveTemplates(tpls.slice(0, 50))
        patchTab(activeTabId, (t) => ({
          logs: [...t.logs, mkLog('info', `  ★ 템플릿 저장: ${label}`)],
        }))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [tabs, activeTabId, addTab, closeTab, setActiveTabId, patchTab, openSlashPalette])

  // ── 히스토리 "다시 실행" prefill 수신 ──────────────────────────────────────
  // location.key는 navigate마다 고유 — 같은 미션을 연속으로 다시 실행해도 동작
  const location = useLocation()
  const lastPrefillKey = useRef<string | null>(null)
  useEffect(() => {
    const prefill = (location.state as { prefill?: string } | null)?.prefill
    if (prefill && lastPrefillKey.current !== location.key) {
      lastPrefillKey.current = location.key
      // 실행 중인 탭을 덮지 않고 빈/유휴 탭 재사용 또는 새 탭에 채운다(중복 추가 방지)
      openPrefillTab(prefill)
      textareaRef.current?.focus()
    }
  }, [location.key, location.state, openPrefillTab])

  // ── Cancel ─────────────────────────────────────────────────────────────────
  const handleCancel = useCallback(async () => {
    if (!activeTab) return
    if (activeTab.missionId) await api.cancelMission(activeTab.missionId).catch(() => {})
    disconnectRefs.current.get(activeTabId)?.()
    disconnectRefs.current.delete(activeTabId)
    patchTab(activeTabId, (t) => ({
      running: false, prompt: '',
      logs: [...t.logs, mkLog('info', '  Cancelled.')],
    }))
  }, [activeTab, activeTabId, patchTab, disconnectRefs])

  // ── Submit ─────────────────────────────────────────────────────────────────
  const submit = useCallback(async () => {
    const tab = tabs.find((t) => t.tabId === activeTabId)
    if (!tab) return
    const text = tab.prompt.trim()
    if (!text || tab.running) return
    const tabId = activeTabId  // capture for closure
    const tabLabel = tab.label

    // ── Slash commands ──
    if (text.startsWith('/')) {
      if (text === '/cancel') {
        if (tab.missionId) await api.cancelMission(tab.missionId).catch(() => {})
        disconnectRefs.current.get(tabId)?.()
        disconnectRefs.current.delete(tabId)
        patchTab(tabId, (t) => ({
          running: false, prompt: '',
          logs: [...t.logs, mkLog('info', '  Cancelled.')],
        }))
        return
      }
      if (text === '/clear') {
        patchTab(tabId, { logs: [], agents: [], completedCount: 0, totalTasks: 0, totalCost: 0, prompt: '', missionResult: null })
        return
      }
      if (text === '/history') {
        navigate('/history')
        return
      }
      if (text === '/templates') {
        const tpls = loadTemplates()
        if (tpls.length === 0) {
          patchTab(tabId, (t) => ({
            prompt: '',
            logs: [...t.logs, mkLog('info', '  저장된 템플릿이 없습니다. Ctrl+Shift+S로 현재 입력을 저장하세요.')],
          }))
        } else {
          const lines = tpls.map((tpl, i) => mkLog('info', `  [${i + 1}] ${tpl.label}`))
          patchTab(tabId, (t) => ({
            prompt: '',
            logs: [...t.logs, mkLog('phase', '── 저장된 미션 템플릿 ─────────────────────────'), ...lines, mkLog('dim', '  템플릿을 사용하려면 /tpl:N (예: /tpl:1)')],
          }))
        }
        return
      }
      if (text.startsWith('/tpl:')) {
        const idx = parseInt(text.slice('/tpl:'.length), 10) - 1
        const tpls = loadTemplates()
        if (idx >= 0 && idx < tpls.length) {
          patchTab(tabId, { prompt: tpls[idx].prompt })
        } else {
          patchTab(tabId, (t) => ({ prompt: '', logs: [...t.logs, mkLog('error', `  템플릿 #${idx + 1} 없음`)] }))
        }
        return
      }
      if (text.startsWith('/effort:')) {
        const level = text.slice('/effort:'.length)
        if (['balanced', 'thorough', 'max', 'xhigh', 'ultracode'].includes(level)) {
          patchTab(tabId, (t) => ({ effort: level, prompt: '', logs: [...t.logs, mkLog('info', `  Effort → ${level}`)] }))
        } else {
          patchTab(tabId, { prompt: '' })
        }
        return
      }
      if (text.startsWith('/model:')) {
        const alias = text.slice('/model:'.length)
        const map: Record<string, string> = { auto: '', opus: 'claude-opus-4-8', sonnet: 'claude-sonnet-4-6', haiku: 'claude-haiku-4-5-20251001' }
        if (alias in map) {
          patchTab(tabId, (t) => ({ model: map[alias], prompt: '', logs: [...t.logs, mkLog('info', `  Model → ${map[alias] || '자동(역할별)'}`)] }))
        } else {
          patchTab(tabId, { prompt: '' })
        }
        return
      }
      patchTab(tabId, { prompt: '' })
      return
    }

    pushHistory(text)
    historyIdxRef.current = -1
    savedPromptRef.current = ''

    const label = text.slice(0, 18) + (text.length > 18 ? '…' : '')

    patchTab(tabId, (t) => ({
      running: true, missionResult: null, label,
      logs: [
        ...t.logs,
        ...(t.logs.length > 0 ? [mkLog('dim', `\n${'─'.repeat(52)}`)] : []),
        mkLog('input', `  ${text}`),
        mkLog('dim', ''),
      ],
      agents: [], completedCount: 0, totalTasks: 0, totalCost: 0,
    }))

    // ── Per-tab event handler (tabId captured in closure) ──
    const handleEvent = (ev: WsEvent) => {
      switch (ev.type) {
        case 'parsing':
          patchTab(tabId, (t) => ({ logs: [...t.logs, mkLog('info', '  ⟳  Analyzing mission...')] }))
          break
        case 'graph':
          patchTab(tabId, (t) => ({
            totalTasks: ev.total_tasks,
            agents: ev.tasks.map((tk) => ({ task_id: tk.id, agent: tk.agent, phase: tk.phase, status: 'pending' as const })),
            logs: [...t.logs, mkLog('phase', `  ${ev.phases} phases  ·  ${ev.total_tasks} agents`)],
          }))
          break
        case 'graph_updated': {
          const newCards = ev.added_tasks.map((tk) => ({ task_id: tk.id, agent: tk.agent, phase: tk.phase, status: 'pending' as const }))
          patchTab(tabId, (t) => ({
            agents: [...t.agents, ...newCards],
            totalTasks: t.totalTasks + ev.added_tasks.length,
            logs: [...t.logs, mkLog('info', `  ↳ ${ev.agent} expanded → +${ev.added_tasks.length} agents`)],
          }))
          break
        }
        case 'phase_start':
          patchTab(tabId, (t) => ({ logs: [...t.logs, mkLog('phase', `\n── Phase ${ev.phase + 1} ${'─'.repeat(42)}`)] }))
          break
        case 'agent_start':
          patchTab(tabId, (t) => ({
            agents: t.agents.map((a) => a.task_id === ev.task_id ? { ...a, status: 'running' as const } : a),
            logs: [...t.logs, mkLog('running', `  ▶  ${ev.agent}`)],
          }))
          setAgentRunning(ev.agent, true, tabId, tabLabel)
          break
        case 'agent_done': {
          const { success: ok, duration_ms: ms, cost, content_preview } = ev
          const newLogs: LogEntry[] = [mkLog(ok ? 'result_ok' : 'result_fail', `  ${ok ? '✓' : '✗'}  ${ev.agent}   ${(ms / 1000).toFixed(1)}s  $${cost.toFixed(4)}`)]
          if (content_preview) newLogs.push(mkLog('dim', `     ${content_preview.slice(0, 180)}`))
          patchTab(tabId, (t) => ({
            agents: t.agents.map((a) => a.task_id === ev.task_id ? { ...a, status: ok ? 'ok' as const : 'fail' as const, cost, duration_ms: ms, streamText: undefined } : a),
            completedCount: t.completedCount + 1,
            totalCost: t.totalCost + cost,
            logs: [...t.logs, ...newLogs],
          }))
          setAgentRunning(ev.agent, false, tabId, tabLabel)
          break
        }
        case 'mission_done':
          patchTab(tabId, (t) => {
            // 이벤트의 summary는 웹용 짧은 요약(단일 결과는 600자 truncate) —
            // 미션 상세에서 결과 전문을 가져와 표시를 교체한다 (잘림 '…' 해소)
            const dbId = t.missionDbIds[t.missionDbIds.length - 1]
            if (dbId != null) fetchFullResult(tabId, dbId, ev.summary ?? '', patchTab)
            return {
              running: false, prompt: '',
              missionResult: { success: ev.success, summary: ev.summary ?? '', totalCost: ev.total_cost },
            }
          })
          clearTabAgents(tabId)  // 잔여 실행표시 정리(이벤트 유실 대비)
          playChime(ev.success)
          notifyDesktop(
            ev.success ? '✅ MAESTRO — 미션 완료' : '❌ MAESTRO — 미션 실패',
            `$${(ev.total_cost ?? 0).toFixed(4)} · ${((ev.summary ?? '').trim() || text).slice(0, 140)}`,
          )
          break
        case 'report_saved':
          patchTab(tabId, (t) => ({ logs: [...t.logs, mkLog('file', `  ↳  Saved: ${ev.path}`)] }))
          break
        case 'risk_retry':
          patchTab(tabId, (t) => ({ logs: [...t.logs,
            mkLog('phase', `\n── Risk Retry (attempt ${ev.attempt}) ${'─'.repeat(28)}`),
            mkLog('info', `  ↺  Rejected: ${ev.reason}`),
            mkLog('info', '  Revising strategy and re-running backtest...'),
          ]}))
          break
        case 'replanned':
          patchTab(tabId, (t) => ({ logs: [...t.logs,
            mkLog('phase', `\n── Adaptive Replan ${'─'.repeat(33)}`),
            mkLog('info', `  ↺  Phase ${ev.phase} failed — adjusting remaining ${ev.new_phases} phase(s)`),
          ]}))
          break
        case 'agent_progress': {
          const { progress_type: pt, agent } = ev
          if (pt === 'text_delta') {
            patchTab(tabId, (t) => ({
              agents: t.agents.map((a) => a.task_id === ev.task_id
                ? { ...a, streamText: ((a.streamText ?? '') + String(ev.text)).slice(-200) }
                : a),
            }))
          } else {
            let entry: LogEntry | null = null
            if (pt === 'thinking') entry = mkLog('dim', `  💭 [${agent}] ${String(ev.text).slice(0, 200)}`)
            else if (pt === 'tool_use') entry = mkLog('dim', `  ⚙  [${agent}] ${ev.name}(${String(ev.input_preview).slice(0, 120)})`)
            else if (pt === 'tool_result') entry = mkLog('dim', `     ${ev.is_error ? '✗' : '✓'} ${String(ev.preview).slice(0, 150)}`)
            else if (pt === 'task_progress') entry = mkLog('dim', `  🔄 [${agent}] ${ev.description}${ev.tool ? ` (${ev.tool})` : ''}`)
            if (entry) patchTab(tabId, (t) => ({ logs: [...t.logs, entry!] }))
          }
          break
        }
        case 'cancelled':
          patchTab(tabId, (t) => ({
            running: false, prompt: '',
            logs: [...t.logs, mkLog('info', '  Cancelled.')],
          }))
          clearTabAgents(tabId)
          break
        case 'error':
          patchTab(tabId, (t) => ({
            running: false, prompt: '',
            missionResult: { success: false, summary: ev.message, totalCost: t.totalCost },
            logs: [...t.logs, mkLog('error', `  ✗  ${ev.message}`)],
          }))
          clearTabAgents(tabId)
          playChime(false)
          notifyDesktop('❌ MAESTRO — 오류', ev.message)
          break
      }
    }

    try {
      const { mission_id, db_id } = await api.startMission(text, {
        model_override: tab.model,
        effort: tab.effort,
        allow_all: tab.permissionLevel === 'max',
        exec_mode: tab.execMode,
        context_mission_ids: tab.missionDbIds.length > 0 ? tab.missionDbIds : undefined,
      })
      patchTab(tabId, (t) => ({
        missionId: mission_id,
        ...(db_id != null ? { missionDbIds: [...t.missionDbIds, db_id] } : {}),
      }))
      const disc = connectMissionWs(mission_id, handleEvent, () => {
        patchTab(tabId, (t) => t.running ? {
          running: false,
          logs: [...t.logs, mkLog('error', '  Connection lost. Check history for results.')],
        } : {})
        clearTabAgents(tabId)  // WS 종료 시 잔여 실행표시 정리
      })
      disconnectRefs.current.set(tabId, disc)
    } catch (err) {
      const e = err as Error & { status?: number }
      const capped = e.status === 429
      patchTab(tabId, (t) => ({
        running: false,
        logs: [...t.logs, mkLog('error', capped ? `  ⛔ ${e.message}` : `  Failed to start: ${e.message}`)],
      }))
      clearTabAgents(tabId)
    }
  }, [tabs, activeTabId, patchTab, setAgentRunning, clearTabAgents, navigate, disconnectRefs])

  // ── Input handlers ─────────────────────────────────────────────────────────
  const handleChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value
    patchTab(activeTabId, { prompt: val })
    const cursor = e.target.selectionStart ?? val.length
    updateFromInput(val, cursor)
  }, [activeTabId, patchTab, updateFromInput])

  const applyDropdownSel = useCallback((item: string) => {
    if (!dd || !activeTab) return
    const el = textareaRef.current
    const cursor = el?.selectionStart ?? activeTab.prompt.length
    let next: string
    if (dd.mode === 'agent') {
      next = `${activeTab.prompt.slice(0, dd.atStart)}@${item} ${activeTab.prompt.slice(cursor)}`
    } else {
      next = item
    }
    patchTab(activeTabId, { prompt: next })
    closeDd()
    setTimeout(() => {
      const ta = textareaRef.current
      if (ta) {
        ta.focus()
        const pos = dd.mode === 'agent' ? dd.atStart + item.length + 2 : item.length
        ta.setSelectionRange(pos, pos)
      }
    }, 0)
  }, [dd, activeTab, activeTabId, patchTab, closeDd])

  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (dd) {
      if (e.key === 'ArrowDown') { e.preventDefault(); moveSel(1); return }
      if (e.key === 'ArrowUp')   { e.preventDefault(); moveSel(-1); return }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); if (dd.items[dd.sel]) applyDropdownSel(dd.items[dd.sel]); return }
      if (e.key === 'Escape') { e.preventDefault(); closeDd(); return }
    }

    // Shift+Tab → 실행 모드 순환 (auto_edit → plan → ask) — VS Code Claude Code 방식
    if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault()
      if (activeTab?.running) return
      const idx = EXEC_MODES.findIndex((m) => m.value === activeTab?.execMode)
      const next = EXEC_MODES[(idx + 1) % EXEC_MODES.length]
      patchTab(activeTabId, (t) => ({
        execMode: next.value,
        logs: [...t.logs, mkLog('info', `  ⇄ 모드: ${next.ko} (Shift+Tab)`)],
      }))
      return
    }

    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); return }

    const prompt = activeTab?.prompt ?? ''
    if (!dd && e.key === 'ArrowUp' && prompt.indexOf('\n') === -1) {
      e.preventDefault()
      const stored = loadHistory()
      if (stored.length === 0) return
      if (historyIdxRef.current === -1) savedPromptRef.current = prompt
      const next = Math.min(historyIdxRef.current + 1, stored.length - 1)
      historyIdxRef.current = next
      patchTab(activeTabId, { prompt: stored[next] })
      return
    }
    if (!dd && e.key === 'ArrowDown' && prompt.indexOf('\n') === -1) {
      e.preventDefault()
      if (historyIdxRef.current === -1) return
      const next = historyIdxRef.current - 1
      if (next < 0) {
        historyIdxRef.current = -1
        patchTab(activeTabId, { prompt: savedPromptRef.current })
      } else {
        historyIdxRef.current = next
        patchTab(activeTabId, { prompt: loadHistory()[next] })
      }
    }
  }, [dd, submit, activeTab, activeTabId, patchTab, applyDropdownSel])

  // 결과물 경로 클릭: Electron IPC → 웹은 백엔드 API(/api/system/open-path) →
  // 둘 다 실패하면 클립보드 복사 폴백
  const copyPath = useCallback((text: string) => {
    const p = text.replace(/^\s+↳\s+Saved:\s+/, '').trim()
    const eapi = (window as unknown as { electronAPI?: { openPath?: (p: string) => Promise<boolean> } }).electronAPI
    if (eapi?.openPath) {
      eapi.openPath(p).then((ok) => { if (!ok) navigator.clipboard.writeText(p).catch(() => {}) })
    } else {
      api.openPath(p).catch(() => navigator.clipboard.writeText(p).catch(() => {}))
    }
  }, [])

  // ── Derived ────────────────────────────────────────────────────────────────
  const progress      = activeTab && activeTab.totalTasks > 0 ? Math.round((activeTab.completedCount / activeTab.totalTasks) * 100) : 0
  const runningAgents = useMemo(() => activeTab?.agents.filter((a) => a.status === 'running') ?? [], [activeTab?.agents])
  const phaseGroups   = useMemo(() =>
    (activeTab?.agents ?? []).reduce<Record<number, AgentCard[]>>((acc, a) => {
      ;(acc[a.phase] ??= []).push(a)
      return acc
    }, {}), [activeTab?.agents])

  const ddItems = useMemo<{ label: string; desc?: string }[]>(() => {
    if (!dd) return []
    if (dd.mode === 'agent') return dd.items.map((a) => ({ label: a }))
    return dd.items.map((cmd) => ({ label: cmd, desc: SLASH_COMMANDS.find((c) => c.cmd === cmd)?.desc }))
  }, [dd])

  if (!activeTab) return null

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <div style={S.root}>

      {/* ── Header ── */}
      <div className="mc-header" style={S.header}>
        <span style={S.logo}>💬 채팅</span>
        <div style={S.controls}>
          <span style={S.ctrlLabel}>Model</span>
          <select style={S.sel} value={activeTab.model}
            onChange={(e) => patchTab(activeTabId, { model: e.target.value })}
            disabled={activeTab.running}>
            {MODEL_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <span style={S.ctrlLabel}>Effort</span>
          <select style={S.sel} value={activeTab.effort}
            onChange={(e) => patchTab(activeTabId, { effort: e.target.value })}
            disabled={activeTab.running}>
            {EFFORT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
        {activeTab.running && (
          <button style={S.cancelBtn} onClick={handleCancel}>■ Cancel</button>
        )}
      </div>

      {/* ── Tab Bar ── */}
      <div className="tab-bar">
        {tabs.map((tab) => {
          const dotStatus: DotStatus = tab.running
            ? 'running'
            : tab.missionResult
              ? (tab.missionResult.success ? 'ok' : 'fail')
              : 'idle'
          return (
            <div
              key={tab.tabId}
              className={`mission-tab${tab.tabId === activeTabId ? ' active' : ''}`}
              onClick={() => setActiveTabId(tab.tabId)}
            >
              <PulseDot status={dotStatus} />
              <span>{tab.label}</span>
              {tabs.length > 1 && (
                <button
                  className="close-btn"
                  onClick={(e) => { e.stopPropagation(); closeTab(tab.tabId) }}
                >×</button>
              )}
            </div>
          )
        })}
        {tabs.length < MAX_TABS && (
          <button className="add-tab-btn" onClick={addTab} title="새 탭 추가">+</button>
        )}
      </div>

      {/* ── Body ── */}
      <div className="mc-body" style={S.body}>

        {/* Terminal */}
        <div style={S.terminal} ref={terminalRef}>

          {activeTab.logs.length === 0 && !activeTab.running && !activeTab.missionResult && (
            <div style={S.emptyState}>
              <div style={S.emptyIcon}>⚡</div>
              <div style={S.emptyTitle}>MAESTRO</div>
              <div style={S.emptyDesc}>
                Describe what you want to build or analyze.<br />
                Commander will assign agents automatically.
              </div>
              <div style={{ fontSize: 10, color: 'var(--txt-dim)', marginTop: 16, lineHeight: 1.9 }}>
                <span style={{ color: 'var(--accent)' }}>@agent</span> — 특정 에이전트 지정 &nbsp;·&nbsp;
                <span style={{ color: 'var(--accent)' }}>/clear</span> — 로그 초기화<br />
                <span style={{ color: 'var(--accent)' }}>↑ ↓</span> — 이전 프롬프트 탐색 &nbsp;·&nbsp;
                <span style={{ color: 'var(--accent)' }}>Shift+Enter</span> — 줄바꿈
              </div>
            </div>
          )}

          <div style={S.logContainer}>
            {activeTab.logs.map((entry) => (
              <div
                key={entry.id}
                onClick={entry.type === 'file' ? () => copyPath(entry.text) : undefined}
                style={{
                  color: LOG_VAR[entry.type],
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-all',
                  fontWeight: entry.type === 'input' ? 600 : 400,
                  cursor: entry.type === 'file' ? 'pointer' : 'default',
                }}
              >
                {entry.text}
              </div>
            ))}
            {activeTab.running && <span style={S.cursor}>▌</span>}
          </div>

          {/* 결과 배너 — 로그 하단 */}
          {activeTab.missionResult && (
            <div style={{
              marginTop: 16, padding: '12px 16px', borderRadius: 8,
              border: activeTab.missionResult.success ? '1px solid rgba(16,185,129,0.3)' : '1px solid rgba(239,68,68,0.3)',
              background: activeTab.missionResult.success ? 'rgba(16,185,129,0.05)' : 'rgba(239,68,68,0.05)',
              borderLeft: activeTab.missionResult.success ? '3px solid var(--success)' : '3px solid var(--error)',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: activeTab.missionResult.summary ? 8 : 0 }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: activeTab.missionResult.success ? 'var(--success)' : 'var(--error)' }}>
                  {activeTab.missionResult.success ? '✓ 완료' : '✗ 실패'}
                </span>
                <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>
                  ${activeTab.missionResult.totalCost.toFixed(4)}
                </span>
                {activeTab.missionResult.summary && (
                  <button
                    onClick={() => setBigView(true)}
                    title="결과를 큰 창으로 보기"
                    style={{ marginLeft: 'auto', fontSize: 11, padding: '3px 10px', borderRadius: 6, cursor: 'pointer',
                      background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)' }}
                  >⤢ 크게 보기</button>
                )}
              </div>
              {activeTab.missionResult.summary && (
                <div style={{ maxHeight: '60vh', overflowY: 'auto', paddingRight: 6 }}>
                  <MarkdownView source={activeTab.missionResult.summary} />
                </div>
              )}
            </div>
          )}

          <div ref={logEndRef} />
        </div>

        {/* Pipeline panel */}
        <div className="mc-pipeline" style={S.pipeline}>
          {runningAgents.length > 0 && (
            <div style={S.pSection}>
              <div style={S.pSectionTitle}>
                <span style={{ color: 'var(--mc-running)', marginRight: 5 }}>●</span>Running
              </div>
              {runningAgents.map((a) => (
                <div key={a.task_id} style={S.runningCard}>
                  <PulseDot status="running" />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ color: 'var(--mc-running)', fontWeight: 600, fontSize: 12 }}>{a.agent}</span>
                    {a.streamText && (
                      <div style={{ fontSize: 10, color: 'var(--mc-log-dim)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginTop: 2, fontFamily: '"Cascadia Code", monospace' }}>
                        {a.streamText}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {Object.keys(phaseGroups).length > 0 && (
            <div style={S.pSection}>
              <div style={S.pSectionTitle}>Pipeline</div>
              {Object.entries(phaseGroups).map(([phase, cards]) => (
                <div key={phase} style={{ marginBottom: 12 }}>
                  <div style={S.phaseTag}>Phase {Number(phase) + 1}</div>
                  {cards.map((card) => (
                    <div key={card.task_id} style={S.agentRow}>
                      <PulseDot status={card.status} />
                      <span style={{ flex: 1, fontSize: 12, color: card.status === 'ok' ? 'var(--success)' : card.status === 'fail' ? 'var(--error)' : card.status === 'running' ? 'var(--mc-running)' : 'var(--txt-dim)' }}>
                        {card.agent}
                      </span>
                      {card.cost !== undefined && (
                        <span style={{ fontSize: 10, color: 'var(--mc-log-dim)' }}>${card.cost.toFixed(3)}</span>
                      )}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}

          {activeTab.agents.length === 0 && (
            <div style={{ padding: '24px 0', textAlign: 'center', color: 'var(--txt-dim)', fontSize: 11 }}>
              No agents yet
            </div>
          )}

          {activeTab.totalTasks > 0 && (
            <div style={S.statsBox}>
              <div style={S.statsRow}>
                <span>{activeTab.completedCount}/{activeTab.totalTasks}</span>
                <span>{progress}%</span>
              </div>
              <div style={S.progressTrack}>
                <div style={{ ...S.progressBar, width: `${progress}%` }} />
              </div>
              <div style={{ ...S.statsRow, marginTop: 10 }}>
                <span>Cost</span>
                <span style={{ color: 'var(--txt)', fontFamily: 'monospace' }}>${activeTab.totalCost.toFixed(4)}</span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ── Input Bar ── */}
      <div style={S.inputBar}>
        <div style={{ position: 'relative' }}>
          {dd && ddItems.length > 0 && (
            <div style={S.dropdown}>
              {ddItems.map((item, i) => (
                <div
                  key={item.label}
                  onMouseDown={(e) => { e.preventDefault(); applyDropdownSel(item.label) }}
                  style={{ ...S.ddItem, background: i === dd.sel ? 'rgba(59,130,246,0.12)' : 'transparent', color: i === dd.sel ? 'var(--accent)' : 'var(--txt-muted)' }}
                >
                  <span style={{ fontFamily: '"Cascadia Code", monospace', fontSize: 12, fontWeight: 600 }}>
                    {dd.mode === 'agent' ? `@${item.label}` : item.label}
                  </span>
                  {item.desc && <span style={{ fontSize: 10, color: 'var(--mc-log-dim)', marginLeft: 8 }}>{item.desc}</span>}
                </div>
              ))}
            </div>
          )}

          <div style={{ ...S.inputWrap, opacity: activeTab.running ? 0.75 : 1, borderColor: activeTab.running ? 'var(--mc-running)' : activeTab.permissionLevel === 'max' ? 'rgba(239,68,68,0.4)' : 'var(--border)' }}>
            <span style={S.promptSign}>&gt;</span>
            <textarea
              ref={textareaRef}
              value={activeTab.prompt}
              onChange={handleChange}
              onKeyDown={handleKeyDown}
              readOnly={activeTab.running}
              placeholder={activeTab.running
                ? '실행 중... (Cancel 버튼으로 취소)'
                : 'Describe your task…   Enter=실행  Shift+Enter=개행  @=에이전트  /=명령어  ↑↓=히스토리'
              }
              rows={1}
              style={{ ...S.textarea, color: activeTab.running ? 'var(--txt-muted)' : 'var(--txt)' }}
            />
            <button
              onClick={submit}
              disabled={activeTab.running || !activeTab.prompt.trim()}
              style={{ ...S.runBtn, opacity: activeTab.running || !activeTab.prompt.trim() ? 0.3 : 1 }}
            >↵</button>
          </div>
        </div>

        {/* ── Mode selector + Permission button ── */}
        <div style={S.modeBar}>
          {EXEC_MODES.map(({ value, icon, label }) => (
            <button
              key={value}
              onClick={() => patchTab(activeTabId, { execMode: value })}
              disabled={activeTab.running}
              style={{
                ...S.modeBtn,
                background: activeTab.execMode === value ? 'var(--accent)' : 'transparent',
                color: activeTab.execMode === value ? 'white' : 'var(--txt-muted)',
                borderColor: activeTab.execMode === value ? 'var(--accent)' : 'var(--border)',
                opacity: activeTab.running ? 0.45 : 1,
              }}
            >
              {icon} {label}
            </button>
          ))}
          <div style={{ marginLeft: 'auto' }}>
            <button
              onClick={() => patchTab(activeTabId, (t) => ({
                permissionLevel: t.permissionLevel === 'max' ? 'default' : 'max',
              }))}
              title={activeTab.permissionLevel === 'max' ? '최상위 권한 ON (클릭하여 해제)' : '일반 권한 (클릭하여 최상위 권한 활성화)'}
              style={{
                ...S.permBtn,
                background: activeTab.permissionLevel === 'max' ? 'rgba(239,68,68,0.12)' : 'transparent',
                borderColor: activeTab.permissionLevel === 'max' ? 'rgba(239,68,68,0.5)' : 'var(--border)',
                color: activeTab.permissionLevel === 'max' ? 'var(--error)' : 'var(--txt-muted)',
              }}
            >
              🛡 {activeTab.permissionLevel === 'max' ? '최상위 권한' : '일반 권한'}
            </button>
          </div>
        </div>
      </div>

      {/* ── 결과 크게 보기 모달 ── */}
      {bigView && activeTab.missionResult?.summary && (
        <div
          onClick={() => setBigView(false)}
          style={{
            position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.55)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '4vh 4vw',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 12,
              width: 'min(1000px, 96vw)', maxHeight: '92vh', display: 'flex', flexDirection: 'column',
              boxShadow: '0 24px 80px rgba(0,0,0,0.5)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 18px', borderBottom: '1px solid var(--border)' }}>
              <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--txt)' }}>
                {activeTab.missionResult.success ? '✓ 결과' : '✗ 결과'}
              </span>
              <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>${activeTab.missionResult.totalCost.toFixed(4)}</span>
              <button
                onClick={() => setBigView(false)}
                style={{ marginLeft: 'auto', fontSize: 18, lineHeight: 1, cursor: 'pointer', background: 'none', border: 'none', color: 'var(--txt-muted)' }}
              >✕</button>
            </div>
            <div style={{ overflowY: 'auto', padding: '18px 22px' }}>
              <MarkdownView source={activeTab.missionResult.summary} />
            </div>
          </div>
        </div>
      )}

      {/* ── Global styles ── */}
      <style>{`
        @keyframes agentPulse {
          0%, 100% { opacity: 1; }
          50%       { opacity: 0.3; }
        }
        @keyframes cursorBlink {
          0%, 100% { opacity: 1; }
          50%       { opacity: 0; }
        }
        select option { background: var(--bg-surface); color: var(--txt); }
        textarea::placeholder { color: var(--txt-dim); }
        textarea[readonly]::placeholder { color: var(--txt-muted); }
        textarea:focus { outline: none; }
        textarea::-webkit-scrollbar { width: 4px; }
        textarea::-webkit-scrollbar-thumb { background: var(--border); border-radius: 2px; }
        .tab-bar::-webkit-scrollbar { height: 3px; }
        .tab-bar::-webkit-scrollbar-thumb { background: var(--txt-dim); border-radius: 2px; }
      `}</style>
    </div>
  )
}

// ── Styles ────────────────────────────────────────────────────────────────────

const S = {
  root: {
    display: 'flex',
    flexDirection: 'column' as const,
    height: '100%',
    background: 'var(--bg-base)',
    overflow: 'hidden',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  },
  header: {
    height: 48,
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '0 16px',
    background: 'var(--bg-surface)',
    borderBottom: '1px solid var(--border)',
    flexShrink: 0,
  },
  logo: {
    fontSize: 12, fontWeight: 700, letterSpacing: '1px',
    color: 'var(--txt-muted)', textTransform: 'uppercase' as const, marginRight: 8,
  },
  controls: { display: 'flex', alignItems: 'center', gap: 8 },
  ctrlLabel: { fontSize: 10, color: 'var(--mc-log-dim)', textTransform: 'uppercase' as const, letterSpacing: '0.5px' },
  sel: {
    background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 6,
    color: 'var(--txt-muted)', fontSize: 12, padding: '4px 8px', cursor: 'pointer', outline: 'none',
  },
  cancelBtn: {
    marginLeft: 'auto', padding: '5px 14px',
    background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.25)',
    borderRadius: 6, color: 'var(--error)', fontSize: 12, cursor: 'pointer', letterSpacing: '0.3px',
  },
  body: { flex: 1, display: 'flex', overflow: 'hidden', minHeight: 0 },
  terminal: {
    flex: 1, overflowY: 'auto' as const, background: 'var(--mc-term-bg)',
    padding: '20px 24px', position: 'relative' as const, minWidth: 0,
  },
  emptyState: {
    position: 'absolute' as const, top: '45%', left: '50%',
    transform: 'translate(-50%, -50%)', textAlign: 'center' as const,
    pointerEvents: 'none' as const, userSelect: 'none' as const,
  },
  emptyIcon:  { fontSize: 32, marginBottom: 12, filter: 'grayscale(0.3)' },
  emptyTitle: { fontSize: 14, fontWeight: 600, color: 'var(--mc-log-dim)', marginBottom: 8, letterSpacing: '0.5px' },
  emptyDesc:  { fontSize: 12, color: 'var(--txt-dim)', lineHeight: 1.7 },
  logContainer: {
    fontFamily: '"Cascadia Code", "Fira Code", "Consolas", monospace',
    fontSize: 12.5, lineHeight: 1.75,
  },
  cursor: {
    color: 'var(--mc-running)', animation: 'cursorBlink 1s ease-in-out infinite', display: 'inline-block',
  },
  pipeline: {
    width: 230, flexShrink: 0, borderLeft: '1px solid var(--border)',
    background: 'var(--bg-base)', overflowY: 'auto' as const, padding: '16px 14px',
  },
  pSection:      { marginBottom: 22 },
  pSectionTitle: {
    fontSize: 10, fontWeight: 700, color: 'var(--mc-log-dim)', letterSpacing: '1.5px',
    textTransform: 'uppercase' as const, marginBottom: 10, display: 'flex', alignItems: 'center',
  },
  phaseTag: {
    fontSize: 10, color: 'var(--mc-log-phase)', fontWeight: 600,
    marginBottom: 5, paddingLeft: 6, borderLeft: '2px solid var(--mc-log-phase)', lineHeight: 1.6,
  },
  runningCard: {
    display: 'flex', alignItems: 'flex-start', gap: 8, padding: '7px 10px',
    background: 'rgba(251,191,36,0.05)', border: '1px solid rgba(251,191,36,0.12)',
    borderRadius: 7, marginBottom: 6,
  },
  agentRow: { display: 'flex', alignItems: 'center', gap: 7, padding: '3px 4px', borderRadius: 4, marginBottom: 3 },
  statsBox:  { borderTop: '1px solid var(--border)', paddingTop: 14, marginTop: 4 },
  statsRow:  { display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--mc-log-dim)', marginBottom: 6 },
  progressTrack: { height: 3, background: 'var(--bg-card)', borderRadius: 2, overflow: 'hidden' },
  progressBar: {
    height: '100%', background: 'linear-gradient(90deg, var(--accent), var(--accent-p))',
    borderRadius: 2, transition: 'width 0.4s ease',
  },
  inputBar: {
    padding: '10px 16px', background: 'var(--bg-surface)',
    borderTop: '1px solid var(--border)', flexShrink: 0,
  },
  inputWrap: {
    display: 'flex', alignItems: 'flex-start', gap: 10,
    background: 'var(--mc-term-bg)', border: '1px solid var(--border)',
    borderRadius: 8, padding: '8px 14px', transition: 'border-color 0.2s, opacity 0.2s',
  },
  promptSign: {
    color: 'var(--accent)', fontFamily: '"Cascadia Code", monospace', fontSize: 15,
    fontWeight: 700, userSelect: 'none' as const, flexShrink: 0, lineHeight: 1.5, paddingTop: 1,
  },
  textarea: {
    flex: 1, background: 'transparent', border: 'none',
    fontFamily: '"Cascadia Code", "Fira Code", "Consolas", monospace', fontSize: 13,
    resize: 'none' as const, outline: 'none', lineHeight: 1.5,
    overflowY: 'hidden' as const, minHeight: `${LINE_H * 1.5}px`,
  },
  runBtn: {
    background: 'transparent', border: 'none', color: 'var(--accent)',
    fontSize: 20, cursor: 'pointer', padding: '0 2px', flexShrink: 0,
    lineHeight: 1, transition: 'opacity 0.2s', alignSelf: 'flex-end', marginBottom: 2,
  },
  dropdown: {
    position: 'absolute' as const, bottom: 'calc(100% + 4px)', left: 0, right: 0,
    background: 'var(--bg-surface)', border: '1px solid var(--border)',
    borderRadius: 8, overflow: 'hidden', zIndex: 100,
    boxShadow: '0 -8px 24px rgba(0,0,0,0.4)', maxHeight: 220, overflowY: 'auto' as const,
  },
  ddItem: {
    display: 'flex', alignItems: 'center', padding: '7px 14px',
    cursor: 'pointer', gap: 4, borderBottom: '1px solid var(--border)',
  },
  modeBar: {
    display: 'flex', alignItems: 'center', gap: 4,
    paddingTop: 8, flexWrap: 'wrap' as const,
  },
  modeBtn: {
    padding: '3px 11px', borderRadius: 20, border: '1px solid',
    fontSize: 11, fontWeight: 600, cursor: 'pointer',
    transition: 'all 0.15s', letterSpacing: '0.2px',
  },
  permBtn: {
    padding: '3px 10px', borderRadius: 6, border: '1px solid',
    fontSize: 11, fontWeight: 600, cursor: 'pointer',
    transition: 'all 0.15s',
  },
} as const
