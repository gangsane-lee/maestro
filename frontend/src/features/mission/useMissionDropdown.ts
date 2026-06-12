import { useCallback, useState } from 'react'

// 실무 에이전트 23종 (registry 28종 중 mission_router·오케스트레이터 4종 제외 — @힌트용)
export const AGENT_NAMES = [
  'general', 'researcher', 'writer', 'data_analyst', 'domain_expert', 'decision_planner',
  'frontend', 'backend', 'database', 'devops', 'tester', 'code_reviewer', 'docs_writer',
  'market_data', 'strategy', 'backtester', 'risk_manager', 'reporter',
  'equity_analyst', 'technical_analyst',
  'portfolio_manager', 'budget_planner', 'tax_advisor',
]

export interface SlashCommand {
  cmd: string
  desc: string
}

export const SLASH_COMMANDS: SlashCommand[] = [
  { cmd: '/clear',           desc: '로그 및 파이프라인 초기화' },
  { cmd: '/cancel',          desc: '현재 미션 취소' },
  { cmd: '/effort:ultracode', desc: 'Effort를 Ultracode로 설정' },
  { cmd: '/effort:xhigh',    desc: 'Effort를 X-High로 설정' },
  { cmd: '/effort:max',      desc: 'Effort를 Max로 설정' },
  { cmd: '/effort:thorough', desc: 'Effort를 Thorough로 설정' },
  { cmd: '/effort:balanced', desc: 'Effort를 Balanced로 설정' },
  { cmd: '/model:fable',     desc: 'Claude Fable 5 선택' },
  { cmd: '/model:opus',      desc: 'Claude Opus 4.7 선택' },
  { cmd: '/model:sonnet',    desc: 'Claude Sonnet 4.6 선택' },
  { cmd: '/model:haiku',     desc: 'Claude Haiku 4.5 선택' },
  { cmd: '/templates',       desc: '저장된 미션 템플릿 열기' },
  { cmd: '/history',         desc: '히스토리 페이지로 이동' },
]

export type DropdownMode = 'agent' | 'slash'

export interface DropdownState {
  mode: DropdownMode
  query: string
  items: string[]
  sel: number
  atStart: number
}

export function detectDropdown(text: string, cursor: number): DropdownState | null {
  const before = text.slice(0, cursor)

  const atMatch = before.match(/@(\w*)$/)
  if (atMatch) {
    const query = atMatch[1].toLowerCase()
    const items = AGENT_NAMES.filter((a) => a.startsWith(query))
    const atStart = atMatch.index ?? 0
    if (items.length > 0 && atStart >= 0 && atStart < cursor) {
      return { mode: 'agent', query, items, sel: 0, atStart }
    }
  }

  const slashMatch = before.match(/^(\/\w*)$/)
  if (slashMatch) {
    const query = slashMatch[1].toLowerCase()
    const items = SLASH_COMMANDS.filter((c) => c.cmd.startsWith(query)).map((c) => c.cmd)
    if (items.length > 0) {
      return { mode: 'slash', query, items, sel: 0, atStart: 0 }
    }
  }

  return null
}

export function useMissionDropdown() {
  const [dd, setDd] = useState<DropdownState | null>(null)

  const updateFromInput = useCallback((text: string, cursor: number) => {
    setDd(detectDropdown(text, cursor))
  }, [])

  const moveSel = useCallback((delta: number) => {
    setDd((p) => {
      if (!p) return p
      const max = p.items.length - 1
      const next = Math.min(Math.max(p.sel + delta, 0), max)
      return { ...p, sel: next }
    })
  }, [])

  const close = useCallback(() => setDd(null), [])

  const openSlashPalette = useCallback(() => {
    setDd({
      mode: 'slash',
      query: '/',
      items: SLASH_COMMANDS.map((c) => c.cmd),
      sel: 0,
      atStart: 0,
    })
  }, [])

  return { dd, updateFromInput, moveSel, close, setDd, openSlashPalette }
}
