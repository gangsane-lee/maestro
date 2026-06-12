const BASE = '/api'

export type MissionSource = 'web' | 'telegram' | 'cli' | 'schedule'

// 예약 미션 (v5)
export interface Schedule {
  id: number
  name: string
  mission: string
  schedule_type: 'daily' | 'weekly' | 'interval'
  schedule_value: { time?: string; dow?: number; minutes?: number }
  enabled: boolean
  working_dir: string | null
  model: string | null
  effort: string | null
  notify_telegram: boolean
  last_run_at: number | null
  next_run_at: number | null
  created_at: number
}

export interface QueueState {
  max_concurrent: number
  running: { mission_id: string; preview: string }[]
  waiting: { mission_id: string; preview: string }[]
}

export interface MissionSummary {
  id: number
  started_at: number
  mission: string
  success: boolean
  total_cost: number
  source: MissionSource
}

export interface AgentResult {
  task_id: string
  agent: string
  content: string
  success: boolean
  cost: number
  duration_ms: number
  artifacts: string[]
}

export interface MissionDetail extends MissionSummary {
  ended_at: number | null
  summary: string | null
  results: AgentResult[]
}

export interface TraceSpan {
  task_id: string
  agent: string
  success: boolean
  cost: number
  duration_ms: number
  span_id: string | null
  parent_task_id: string | null
  started_at: number | null // epoch sec — v3 마이그레이션 이전 row는 null
}

export interface MissionTrace {
  id: number
  trace_id: string | null
  started_at: number
  ended_at: number | null
  mission: string
  success: boolean
  spans: TraceSpan[]
}

export interface AgentInfo {
  name: string
  description: string
  model: string
  tool_names: string[]
  max_turns: number
  critical: boolean
  domain: string // 'general' | 'dev' | 'invest' | 'wealth'
  is_orchestrator?: boolean
  role?: 'router' | 'orchestrator' | 'worker'
}

// 뉴스 브리핑 (v6)
export interface NewsItem {
  title: string
  link: string
  source: string
  published: string
  published_ts?: number // epoch sec — 48시간 필터·최신순 정렬 기준 (v6 이후 수집분)
}

export interface NewsWatch {
  id: number
  keyword: string
  time: string // HH:MM
  days: number[] // 요일 [0..6] 월=0, 빈 배열 = 매일
  limit_count: number // 수집 기사 수 (1~10)
  enabled: boolean
  notify_telegram: boolean
  last_run_at: number | null
  next_run_at: number | null
  last_items: NewsItem[]
  created_at: number
}

export interface AgentStat {
  count: number
  cost: number
}

export interface HealthState {
  uptime_sec: number
  telegram: boolean
  scheduler: boolean
  queue: QueueState
  system: {
    disk_free_gb: number
    disk_total_gb: number
    ram_used_pct: number | null
  }
}

export interface TickerQuote {
  id: number
  symbol: string
  ticker?: string          // 표시용 티커 (.KS 등 접미사 제거)
  label: string
  name?: string
  market?: string          // KR / US
  market_state?: string    // REGULAR / PRE / POST / CLOSED
  market_label?: string    // 정규장 / 프리장 / 애프터장 / 장마감
  price?: number
  change?: number          // 등락액 (+/-)
  change_pct?: number
  regular_price?: number   // 정규장 가격 (프리/애프터 때 참고)
  prev_close?: number
  is_extended?: boolean    // 프리/애프터 세션 여부
  currency?: string
  error?: string
}

export interface Stats {
  total_cost: number
  total_missions: number
  success_rate: number
  daily: { date: string; total_cost: number; mission_count: number }[]
  agent_stats?: Record<string, AgentStat> // 최근 7일 에이전트별 실행 수·비용
}

// Claude 계정 사용량 한도 윈도우 (claude.ai 설정 화면과 동일 수치)
export interface UsageWindow {
  pct: number
  resets_at: string | null // ISO 8601
}

export interface AccountUsage {
  available: boolean
  reason?: string
  stale?: boolean         // 일시 실패(429 등) — 마지막 성공값 표시 중
  stale_reason?: string
  plan?: string | null
  session?: UsageWindow | null        // 현재 세션 (5시간)
  weekly?: UsageWindow | null         // 주간 — 모든 모델
  weekly_sonnet?: UsageWindow | null  // 주간 — Sonnet 전용
  weekly_opus?: UsageWindow | null    // 주간 — Opus 전용
  fetched_at?: number
}

export interface UsageInfo {
  plan: string
  multiplier: string
  used_cost_usd: number
  limit_usd: number
  used_pct: number
  mission_count: number
  reset_str: string
  reset_seconds: number
  account: AccountUsage
}

export type WsEvent =
  | { type: 'parsing'; mission: string }
  | { type: 'graph'; phases: number; total_tasks: number; tasks: Array<{ id: string; agent: string; phase: number }> }
  | { type: 'graph_updated'; agent: string; added_phases: number; added_tasks: Array<{ id: string; agent: string; phase: number }> }
  | { type: 'phase_start'; phase: number; tasks: string[] }
  | { type: 'agent_start'; task_id: string; agent: string }
  | { type: 'agent_done'; task_id: string; agent: string; success: boolean; cost: number; duration_ms: number; content_preview?: string }
  | { type: 'agent_progress'; task_id: string; agent: string; progress_type: string; [key: string]: unknown }
  | { type: 'mission_done'; success: boolean; total_cost: number; summary?: string }
  | { type: 'report_saved'; path: string }
  | { type: 'risk_retry'; attempt: number; reason: string }
  | { type: 'replanned'; phase: number; new_phases: number }
  | { type: 'cancelled' }
  | { type: 'error'; message: string }

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`${res.status}: ${text}`)
  }
  return res.json() as Promise<T>
}

export const api = {
  startMission: (
    mission: string,
    options?: {
      working_dir?: string
      model_override?: string
      effort?: string
      allow_all?: boolean
      exec_mode?: string
      context_mission_ids?: number[]
    }
  ) =>
    request<{ mission_id: string; db_id?: number }>('/missions', {
      method: 'POST',
      body: JSON.stringify({ mission, ...options }),
    }),

  listMissions: (limit = 20, offset = 0) =>
    request<MissionSummary[]>(`/missions?limit=${limit}&offset=${offset}`),

  getMission: (id: number) =>
    request<MissionDetail>(`/missions/${id}`),

  getMissionTrace: (id: number) =>
    request<MissionTrace>(`/missions/${id}/trace`),

  cancelMission: (missionId: string) =>
    request<{ cancelled: boolean }>(`/missions/${missionId}/cancel`, { method: 'DELETE' }),

  listAgents: () => request<AgentInfo[]>('/agents'),

  runAgent: (name: string, task: string, working_dir?: string) =>
    request<{ agent: string; task: string; content: string; success: boolean; cost: number; duration_ms: number }>(
      `/agents/${name}/run`,
      { method: 'POST', body: JSON.stringify({ task, working_dir }) }
    ),

  getStats: () => request<Stats>('/stats'),

  getUsage: () => request<UsageInfo>('/usage'),

  getQueueState: () => request<QueueState>('/stats/queue'),

  listSchedules: () => request<Schedule[]>('/schedules'),

  createSchedule: (body: {
    name: string
    mission: string
    schedule_type: string
    schedule_value: Record<string, unknown>
    working_dir?: string | null
    model?: string | null
    effort?: string | null
    notify_telegram?: boolean
  }) => request<Schedule>('/schedules', { method: 'POST', body: JSON.stringify(body) }),

  updateSchedule: (id: number, body: Partial<{
    name: string
    mission: string
    schedule_type: string
    schedule_value: Record<string, unknown>
    enabled: boolean
    notify_telegram: boolean
  }>) => request<Schedule>(`/schedules/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),

  deleteSchedule: (id: number) =>
    request<{ deleted: number }>(`/schedules/${id}`, { method: 'DELETE' }),

  runScheduleNow: (id: number) =>
    request<{ started: number }>(`/schedules/${id}/run`, { method: 'POST' }),

  // 뉴스 브리핑
  listNewsWatches: () => request<NewsWatch[]>('/news/watches'),

  createNewsWatch: (body: { keyword: string; time: string; days?: number[]; limit_count?: number; notify_telegram?: boolean }) =>
    request<NewsWatch>('/news/watches', { method: 'POST', body: JSON.stringify(body) }),

  updateNewsWatch: (id: number, body: Partial<{ keyword: string; time: string; days: number[]; limit_count: number; enabled: boolean; notify_telegram: boolean }>) =>
    request<NewsWatch>(`/news/watches/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),

  deleteNewsWatch: (id: number) =>
    request<{ deleted: number }>(`/news/watches/${id}`, { method: 'DELETE' }),

  fetchNewsNow: (id: number) =>
    request<{ keyword: string; items: NewsItem[] }>(`/news/watches/${id}/fetch`, { method: 'POST' }),

  // 실행 중 에이전트 글로벌 스냅샷 (텔레그램·예약 미션 포함)
  getActiveAgents: () =>
    request<{ agents: string[]; queue: QueueState }>('/stats/active'),

  // 시스템 헬스 (uptime·봇·스케줄러·디스크/RAM)
  getHealth: () => request<HealthState>('/stats/health'),

  // ADMIN — 잠금 비밀번호 (DB에 PBKDF2 해시로 저장)
  adminVerify: (password: string) =>
    request<{ ok: boolean }>('/admin/verify', { method: 'POST', body: JSON.stringify({ password }) }),

  adminChangePassword: (current: string, newPassword: string) =>
    request<{ ok: boolean }>('/admin/change-password', {
      method: 'POST', body: JSON.stringify({ current, new: newPassword }),
    }),

  // 로컬 시스템 연동 — 웹 버전에서 Electron IPC 대체 (탐색기에서 경로 열기)
  openPath: (path: string) =>
    request<{ opened: string }>('/system/open-path', { method: 'POST', body: JSON.stringify({ path }) }),

  // 관심종목 시세
  getQuotes: () => request<{ items: TickerQuote[] }>('/quotes'),
  createTickerWatch: (body: { symbol: string; label?: string }) =>
    request<TickerQuote>('/quotes/watches', { method: 'POST', body: JSON.stringify(body) }),
  deleteTickerWatch: (id: number) =>
    request<{ deleted: number }>(`/quotes/watches/${id}`, { method: 'DELETE' }),

  reorderTickerWatches: (ids: number[]) =>
    request<{ ok: boolean; count: number }>('/quotes/watches/reorder', {
      method: 'POST', body: JSON.stringify({ ids }),
    }),

  getMarketIndices: () =>
    request<{ groups: { key: string; items: MarketIndex[] }[] }>('/portfolio/indices'),

  getSentiment: () => request<MarketSentiment>('/portfolio/sentiment'),

  getDeposit: () => request<{ amount_krw: number; amount_usd: number }>('/portfolio/deposit'),
  setDeposit: (body: { amount_krw?: number; amount_usd?: number }) =>
    request<{ ok: boolean; amount_krw: number; amount_usd: number }>('/portfolio/deposit', {
      method: 'POST', body: JSON.stringify(body),
    }),

  // 일별 자산 스냅샷 (자산 추이 그래프·테이블)
  getSnapshots: (start: string, end: string) =>
    request<{ items: AssetSnapshot[] }>(`/portfolio/snapshots?start=${start}&end=${end}`),
  createSnapshotNow: () =>
    request<AssetSnapshot>('/portfolio/snapshot', { method: 'POST' }),
}

export interface AssetSnapshot {
  date: string
  total_asset: number
  eval_amount: number
  purchase_amount: number
  eval_pnl: number
  realized_pnl: number
  pnl_rate: number
  cash_deposit: number
  usd_krw: number
}

export interface MarketIndex {
  name: string
  symbol: string
  price: number | null
  change: number | null
  change_pct: number | null
  error?: string
}

export interface MarketSentiment {
  available: boolean
  score?: number
  rating?: string
  label?: string
  prev_close?: number
  prev_week?: number
  prev_month?: number
}

export function connectMissionWs(
  missionId: string,
  onEvent: (event: WsEvent) => void,
  onClose?: () => void
): () => void {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const host = window.location.hostname
  const port = (import.meta as { env: { DEV: boolean } }).env.DEV ? '8000' : window.location.port
  const portPart = port ? `:${port}` : ''
  const url = `${protocol}//${host}${portPart}/api/missions/${missionId}/ws`

  console.log('[WS] connecting', url)
  const ws = new WebSocket(url)
  ws.onopen = () => console.log('[WS] opened', missionId)
  ws.onmessage = (e) => {
    try {
      const data = JSON.parse(e.data)
      if (data && typeof data.type === 'string') {
        onEvent(data as WsEvent)
      } else {
        console.warn('[WS] message without type field:', data)
      }
    } catch (err) {
      console.error('[WS] parse error:', err, e.data)
    }
  }
  ws.onclose = (e) => {
    console.log('[WS] closed', { code: e.code, reason: e.reason, wasClean: e.wasClean, missionId })
    onClose?.()
  }
  ws.onerror = (e) => {
    console.error('[WS] error', e, { url, missionId })
    onClose?.()
  }

  return () => ws.close()
}
