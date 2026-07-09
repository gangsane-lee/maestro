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

export interface AgentOverride { model?: string; max_turns?: number }
export interface AgentOverridesResponse {
  overrides: Record<string, AgentOverride>
  defaults: Record<string, { model: string; max_turns: number }>
}

// 뉴스룸 커스텀 키워드 카테고리 — key는 카테고리 식별자, query는 Google News 검색식
export interface FeedKeyword {
  key: string
  label: string
  query: string
}

// 뉴스 브리핑 (v6)
export interface NewsItem {
  title: string
  link: string
  source: string
  published: string
  published_ts?: number // epoch sec — 48시간 필터·최신순 정렬 기준 (v6 이후 수집분)
  tags?: string[]       // 주요 뉴스 'related'에서 매칭된 보유종목/키워드 (해시태그 필터용)
  urgent?: boolean      // 속보 — 긴급도 높음(긴급 키워드/내 종목 언급)
  mine?: boolean        // 속보 — 내 보유/관심 종목 언급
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
  bot_ids: number[] // 발송 봇 id 목록, 빈 배열 = 활성 봇 전체
  sort_order: number // 키워드 카드 표시 순서 (▲▼ 재배치)
}

// 뉴스 봇 계정 (ADMIN 관리) — 뉴스 브리핑 발송 대상 텔레그램 봇
export interface NewsBot {
  id: number
  name: string
  token: string
  chat_id: string
  enabled: boolean
  note: string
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
  search_load?: number   // 채팅+메모리북 합산 동시 검색 수
  search_cap?: number    // 합산 동시 검색 상한
  system: {
    disk_free_gb: number
    disk_total_gb: number
    ram_used_pct: number | null
  }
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

// 모듈 수준 응답 캐시 — 같은 데이터를 여러 컴포넌트가 독립 폴링할 때 실호출을 합친다.
// promise 자체를 캐시해 동시 마운트의 중복 발사도 dedupe된다.
let _usageCache: { t: number; p: Promise<UsageInfo> } | null = null
let _idxCache: { t: number; p: Promise<{ groups: { key: string; items: MarketIndex[] }[] }> } | null = null

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  })
  if (!res.ok) {
    const text = await res.text()
    let msg = text
    try { const j = JSON.parse(text); if (j?.detail) msg = typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail) } catch { /* 본문 그대로 */ }
    const err = new Error(msg) as Error & { status?: number }
    err.status = res.status
    throw err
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

  listMissions: (limit = 20, offset = 0, range?: { since?: number; until?: number }) => {
    let q = `/missions?limit=${limit}&offset=${offset}`
    if (range?.since != null) q += `&since=${range.since}`
    if (range?.until != null) q += `&until=${range.until}`
    return request<MissionSummary[]>(q)
  },

  getMission: (id: number) =>
    request<MissionDetail>(`/missions/${id}`),

  getMissionTrace: (id: number) =>
    request<MissionTrace>(`/missions/${id}/trace`),

  cancelMission: (missionId: string) =>
    request<{ cancelled: boolean }>(`/missions/${missionId}/cancel`, { method: 'DELETE' }),

  listAgents: () => request<AgentInfo[]>('/agents'),

  getAgentOverrides: () => request<AgentOverridesResponse>('/agents/overrides'),
  setAgentOverride: (name: string, body: { model?: string; max_turns?: number }) =>
    request<{ ok: boolean; name: string; overrides: Record<string, AgentOverride> }>(
      `/agents/overrides/${name}`, { method: 'PUT', body: JSON.stringify(body) }),

  // 비활성 에이전트(라우팅에서 실제 제외) — locked는 비활성 불가(라우터·대표·general·risk_manager)
  getDisabledAgents: () => request<{ disabled: string[]; locked: string[] }>('/agents/disabled'),
  setDisabledAgents: (disabled: string[]) =>
    request<{ ok: boolean; disabled: string[]; locked: string[]; persisted: boolean }>(
      '/agents/disabled', { method: 'PUT', body: JSON.stringify({ disabled }) }),

  runAgent: (name: string, task: string, working_dir?: string) =>
    request<{ agent: string; task: string; content: string; success: boolean; cost: number; duration_ms: number }>(
      `/agents/${name}/run`,
      { method: 'POST', body: JSON.stringify({ task, working_dir }) }
    ),

  getStats: () => request<Stats>('/stats'),

  // 사이드바 UsageWidget·대시보드 UsageTiles·비용 페이지가 각자 60초 폴링 —
  // 30초 TTL + in-flight 병합으로 실호출을 1회로 합친다. 수동 새로고침(비용 페이지
  // 버튼)만 force=true로 캐시를 우회해 기존 즉시-재조회 동작을 유지한다.
  getUsage: (force = false) => {
    const now = Date.now()
    if (!force && _usageCache && now - _usageCache.t < 30_000) return _usageCache.p
    const p = request<UsageInfo>('/usage')
    _usageCache = { t: now, p }
    p.catch(() => { if (_usageCache?.p === p) _usageCache = null })  // 실패는 캐시하지 않음
    return p
  },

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

  createNewsWatch: (body: { keyword: string; time: string; days?: number[]; limit_count?: number; notify_telegram?: boolean; bot_ids?: number[] }) =>
    request<NewsWatch>('/news/watches', { method: 'POST', body: JSON.stringify(body) }),

  updateNewsWatch: (id: number, body: Partial<{ keyword: string; time: string; days: number[]; limit_count: number; enabled: boolean; notify_telegram: boolean; bot_ids: number[] }>) =>
    request<NewsWatch>(`/news/watches/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),

  deleteNewsWatch: (id: number) =>
    request<{ deleted: number }>(`/news/watches/${id}`, { method: 'DELETE' }),

  reorderNewsWatches: (ids: number[]) =>
    request<{ ok: boolean; count: number }>('/news/watches/reorder', { method: 'POST', body: JSON.stringify({ ids }) }),

  // 뉴스 봇 계정 (ADMIN 관리) + 워치별 발송 대상
  listNewsBots: () => request<NewsBot[]>('/news/bots'),
  createNewsBot: (body: { name: string; token: string; chat_id?: string; note?: string; enabled?: boolean }) =>
    request<NewsBot>('/news/bots', { method: 'POST', body: JSON.stringify(body) }),
  updateNewsBot: (id: number, body: Partial<{ name: string; token: string; chat_id: string; note: string; enabled: boolean }>) =>
    request<NewsBot>(`/news/bots/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteNewsBot: (id: number) =>
    request<{ deleted: number }>(`/news/bots/${id}`, { method: 'DELETE' }),
  testNewsBot: (id: number) =>
    request<{ ok: boolean; chat_id: number | null }>(`/news/bots/${id}/test`, { method: 'POST' }),

  fetchNewsNow: (id: number) =>
    request<{ keyword: string; items: NewsItem[] }>(`/news/watches/${id}/fetch`, { method: 'POST' }),

  // 등록된 모든 활성 워치 일괄 수집
  fetchAllNewsWatches: () =>
    request<{ ran: number; results: { id: number; keyword: string; count: number; error?: string }[] }>(
      '/news/watches/fetch-all', { method: 'POST' }),

  // 카테고리 뉴스 피드 (뉴스룸 탭) — related/breaking/economy/society/world + 커스텀 키워드
  // related는 items[].tags + tags(해시태그 목록) 포함. refresh=true면 캐시 무시(수동 서칭)
  // limit 40 = 클라이언트 2페이지(20건×2) 분량
  getNewsFeed: (category: string, refresh = false, limit = 40) =>
    request<{ category: string; items: NewsItem[]; tags?: string[] }>(
      `/news/feed?category=${encodeURIComponent(category)}&limit=${limit}${refresh ? '&refresh=1' : ''}`),

  // 뉴스룸 커스텀 키워드 카테고리 (ADMIN에서 편집 — 기본값 AI·반도체)
  getFeedKeywords: () => request<{ items: FeedKeyword[] }>('/news/feed-keywords'),
  setFeedKeywords: (items: FeedKeyword[]) =>
    request<{ ok: boolean; count: number }>('/news/feed-keywords', { method: 'PUT', body: JSON.stringify({ items }) }),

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
  openExternal: (url: string) =>
    request<{ opened: string; browser: string }>('/system/open-external', { method: 'POST', body: JSON.stringify({ url }) }),

  // 사용자 계정 + 로그인
  listUsers: () => request<{ items: User[] }>('/users'),
  createUser: (body: { username: string; password: string; is_admin: boolean; note: string; active: boolean; nickname?: string }) =>
    request<{ id: number }>('/users', { method: 'POST', body: JSON.stringify(body) }),
  updateUser: (id: number, fields: Partial<{ username: string; password: string; is_admin: boolean; note: string; active: boolean; nickname: string }>) =>
    request<{ ok: boolean; id: number }>(`/users/${id}`, { method: 'PATCH', body: JSON.stringify(fields) }),
  deleteUser: (id: number) =>
    request<{ deleted: number }>(`/users/${id}`, { method: 'DELETE' }),
  login: (username: string, password: string) =>
    request<{ ok: boolean; id: number; username: string; nickname: string; is_admin: boolean }>('/users/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
  // 본인 프로필 변경 (헤더 계정 메뉴) — 비밀번호 변경은 현재 비밀번호 필수
  updateProfile: (body: { username: string; nickname?: string; new_password?: string; current_password?: string }) =>
    request<{ ok: boolean; id: number; username: string; nickname: string; is_admin: boolean; password_changed: boolean }>(
      '/users/profile', { method: 'POST', body: JSON.stringify(body) }),

  // 하단 티커(60초)와 증권 탭(8초)이 같은 지수를 독립 폴링 — 20초 TTL + in-flight
  // 병합으로 중복 왕복 제거 (서버 캐시 30초보다 짧게 유지해 표시값 불일치 방지).
  // 증권 탭 수동 새로고침만 force=true.
  getMarketIndices: (force = false) => {
    const now = Date.now()
    if (!force && _idxCache && now - _idxCache.t < 20_000) return _idxCache.p
    const p = request<{ groups: { key: string; items: MarketIndex[] }[] }>('/portfolio/indices')
    _idxCache = { t: now, p }
    p.catch(() => { if (_idxCache?.p === p) _idxCache = null })
    return p
  },

  // ── 시장 수급 (증권 '시장 수급' 서브탭) ───────────────────────────────────
  getMarketHeatmap: () =>
    request<{ overall: HeatTile[]; sp500: HeatTile[]; russell: HeatTile[]; note: string }>('/market/heatmap'),
  // 종목 단위 히트맵 (S&P500 주요 구성종목 + KOSPI 시총 상위) — 타일 크기=시총, 색=등락
  getStockHeatmap: () =>
    request<{ groups: HeatStockGroup[]; available: boolean }>('/market/stock-heatmap'),
  getInvestorFlows: (market = '0000', sort = '0', investor = '0') =>
    request<{ items: InvestorFlowRow[]; available: boolean }>(
      `/market/investor-flows?market=${market}&sort=${sort}&investor=${investor}`),
  getProgramTrades: (days = 15) =>
    request<{ markets: { market: string; rows: ProgramTradeRow[] }[]; available: boolean }>(
      `/market/program-trades?days=${days}`),
  getStockSignals: (symbol: string) =>
    request<{ symbol: string; name: string; short: StockSignalRow[]; credit: StockSignalRow[]; available: boolean }>(
      `/market/stock-signals?symbol=${encodeURIComponent(symbol)}`),
  getEarningsCalendar: () =>
    request<{ items: EarningsRow[]; available: boolean; checked?: number }>('/market/earnings'),

  getSentiment: () => request<MarketSentiment>('/portfolio/sentiment'),
  getCryptoSentiment: () => request<CryptoSentiment>('/portfolio/crypto-sentiment'),
  getNightEstimate: () => request<{ tiles: NightEstimateTile[]; futures: MarketIndex[]; note: string }>('/portfolio/night-estimate'),
  getHistory: (symbol: string, range = '1mo') =>
    request<PriceHistory>(`/portfolio/history?symbol=${encodeURIComponent(symbol)}&range=${encodeURIComponent(range)}`),

  // 관심종목 워치 (증권 메인탭 '관심종목')
  // symbols 미지정: 메타데이터만(시세 호출 없음). 지정: 그 심볼만 실시간 시세(화면에 띄운 섹터만).
  getWatchlist: (symbols?: string[]) =>
    request<{ items: TickerWatch[] }>(`/quotes${symbols && symbols.length ? `?symbols=${encodeURIComponent(symbols.join(','))}` : ''}`),
  previewWatch: (symbol: string) =>
    request<TickerWatch>(`/quotes/preview?symbol=${encodeURIComponent(symbol)}`),
  addWatch: (symbol: string, label?: string, sector?: string) =>
    request<TickerWatch>('/quotes/watches', { method: 'POST', body: JSON.stringify({ symbol, label, sector }) }),
  updateWatch: (id: number, fields: { sector?: string; label?: string }) =>
    request<{ ok: boolean; id: number }>(`/quotes/watches/${id}`, { method: 'PATCH', body: JSON.stringify(fields) }),
  deleteWatch: (id: number) =>
    request<{ deleted: number }>(`/quotes/watches/${id}`, { method: 'DELETE' }),
  reorderWatches: (ids: number[]) =>
    request<{ ok: boolean; count: number }>('/quotes/watches/reorder', { method: 'POST', body: JSON.stringify({ ids }) }),

  // 보유 종목(이름/티커/장 구분만 필요한 경량 소비처용 — 뉴스룸 배지 등)
  getHoldings: () => request<{ items: PortfolioHolding[] }>('/portfolio/holdings'),

  getDeposit: () => request<{ amount_krw: number; amount_usd: number }>('/portfolio/deposit'),
  setDeposit: (body: { amount_krw?: number; amount_usd?: number }) =>
    request<{ ok: boolean; amount_krw: number; amount_usd: number }>('/portfolio/deposit', {
      method: 'POST', body: JSON.stringify(body),
    }),

  // 종목 검색 + 시세 상세 (보유종목 추가 팝업)
  searchStocks: (q: string) =>
    request<{ q: string; items: StockSearchResult[] }>(`/portfolio/search?q=${encodeURIComponent(q)}`),
  getStockQuote: (symbol: string) =>
    request<StockQuote>(`/portfolio/quote?symbol=${encodeURIComponent(symbol)}`),

  // 일별 자산 스냅샷 (자산 추이 그래프·테이블)
  getSnapshots: (start: string, end: string) =>
    request<{ items: AssetSnapshot[] }>(`/portfolio/snapshots?start=${start}&end=${end}`),
  createSnapshotNow: () =>
    request<AssetSnapshot>('/portfolio/snapshot', { method: 'POST' }),
  updateSnapshot: (date: string, fields: Partial<AssetSnapshot>) =>
    request<{ ok: boolean; date: string }>(`/portfolio/snapshots/${date}`, {
      method: 'PATCH', body: JSON.stringify(fields),
    }),
  deleteSnapshot: (date: string) =>
    request<{ deleted: number; date: string }>(`/portfolio/snapshots/${date}`, { method: 'DELETE' }),

  // 보유종목 일별 스냅샷 (종목별 추이)
  getHoldingSnapshots: (start: string, end: string, symbol = '') =>
    request<{ items: HoldingSnapshot[] }>(
      `/portfolio/holding-snapshots?start=${start}&end=${end}${symbol ? `&symbol=${encodeURIComponent(symbol)}` : ''}`),
  updateHoldingSnapshot: (date: string, symbol: string, fields: Partial<HoldingSnapshot>) =>
    request<{ ok: boolean }>(
      `/portfolio/holding-snapshots/${date}?symbol=${encodeURIComponent(symbol)}`,
      { method: 'PATCH', body: JSON.stringify(fields) }),
  deleteHoldingSnapshot: (date: string, symbol = '') =>
    request<{ deleted: number }>(
      `/portfolio/holding-snapshots/${date}${symbol ? `?symbol=${encodeURIComponent(symbol)}` : ''}`,
      { method: 'DELETE' }),

  // 자동 스냅샷 설정 (ADMIN) — 시각(HH:MM) + 주기(일, 0=끔). 증권/자산 각각 분리.
  getSnapshotConfig: () =>
    request<{ snapshot_time: string; snapshot_every_days: number }>('/portfolio/snapshot-config'),
  setSnapshotConfig: (snapshot_time: string, snapshot_every_days: number) =>
    request<{ ok: boolean; snapshot_time: string; snapshot_every_days: number }>('/portfolio/snapshot-config', {
      method: 'PUT', body: JSON.stringify({ snapshot_time, snapshot_every_days }),
    }),
  getNetworthSnapshotConfig: () =>
    request<{ snapshot_time: string; snapshot_every_days: number }>('/assets/snapshot-config'),
  setNetworthSnapshotConfig: (snapshot_time: string, snapshot_every_days: number) =>
    request<{ ok: boolean; snapshot_time: string; snapshot_every_days: number }>('/assets/snapshot-config', {
      method: 'PUT', body: JSON.stringify({ snapshot_time, snapshot_every_days }),
    }),

  // ── 순자산(자산 탭) ──────────────────────────────────────────────────────────
  getAssets: () => request<{ items: AssetItem[]; total_asset: number; total_liability: number; net_worth: number; securities: number; group_order: string[] }>('/assets'),
  createAsset: (body: { name: string; amount: number; kind: string; group_name?: string; institution?: string; horizon?: string; memo?: string }) =>
    request<{ ok: boolean; id: number }>('/assets', { method: 'POST', body: JSON.stringify(body) }),
  updateAsset: (id: number, body: Partial<{ name: string; amount: number; kind: string; group_name: string; institution: string; horizon: string; memo: string; sort_order: number }>) =>
    request<{ ok: boolean }>(`/assets/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteAsset: (id: number) =>
    request<{ deleted: number }>(`/assets/${id}`, { method: 'DELETE' }),
  reorderAssets: (ids: number[]) =>
    request<{ ok: boolean }>('/assets/reorder', { method: 'PUT', body: JSON.stringify({ ids }) }),
  setAssetGroupOrder: (groups: string[]) =>
    request<{ ok: boolean }>('/assets/group-order', { method: 'PUT', body: JSON.stringify({ groups }) }),
  setSecuritiesMeta: (institution: string) =>
    request<{ ok: boolean; institution: string }>('/assets/securities-meta', { method: 'PUT', body: JSON.stringify({ institution }) }),
  createAssetSnapshotNow: () => request<NetWorthSnapshot>('/assets/snapshot', { method: 'POST' }),
  getNetWorthSnapshots: (start: string, end: string) =>
    request<{ items: NetWorthSnapshot[] }>(`/assets/snapshots?start=${start}&end=${end}`),
  updateNetWorthSnapshot: (date: string, fields: Partial<NetWorthSnapshot>) =>
    request<{ ok: boolean }>(`/assets/snapshots/${date}`, { method: 'PATCH', body: JSON.stringify(fields) }),
  deleteNetWorthSnapshot: (date: string) =>
    request<{ deleted: number }>(`/assets/snapshots/${date}`, { method: 'DELETE' }),
  getAssetItemSnapshots: (start: string, end: string) =>
    request<{ items: AssetItemSnapshot[] }>(`/assets/item-snapshots?start=${start}&end=${end}`),
  updateAssetItemSnapshot: (date: string, name: string, amount: number) =>
    request<{ ok: boolean }>(`/assets/item-snapshots/${date}?name=${encodeURIComponent(name)}`, { method: 'PATCH', body: JSON.stringify({ amount }) }),
  deleteAssetItemSnapshot: (date: string, name = '') =>
    request<{ deleted: number }>(`/assets/item-snapshots/${date}${name ? `?name=${encodeURIComponent(name)}` : ''}`, { method: 'DELETE' }),

  // ── 경제 메모리칩(스터디북) ──────────────────────────────────────────────────
  analyzeStudy: (raw_text: string, image_paths: string[] = []) =>
    request<{ entries: StudyEntryDraft[] }>('/study/analyze', { method: 'POST', body: JSON.stringify({ raw_text, image_paths }) }),
  uploadStudyImage: async (file: File | Blob, name = 'clip.png'): Promise<{ path: string; name: string }> => {
    const fd = new FormData()
    fd.append('file', file, (file as File).name || name)
    const res = await fetch(`${BASE}/study/upload-image`, { method: 'POST', body: fd })
    if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`)
    return res.json()
  },
  saveStudyNote: (raw_text: string, entries: StudyEntryDraft[], book = '기본') =>
    request<{ ok: boolean; note_id: number | null; ids: number[]; count: number }>('/study/notes', { method: 'POST', body: JSON.stringify({ raw_text, entries, book }) }),
  getStudyBooks: () => request<{ items: string[] }>('/study/books'),
  getStudyRevisions: () =>
    request<{ items: { id: number; raw_text: string; status: string; entry_count: number; created_at: number; live_count: number; titles: string | null }[] }>('/study/revisions'),
  revertStudyRevision: (noteId: number) =>
    request<{ ok: boolean; note_id: number; deleted: number }>(`/study/revisions/${noteId}/revert`, { method: 'POST' }),
  getStudyEntries: (params: { ticker?: string; sector?: string; kind?: string; date_from?: string; date_to?: string; q?: string; book?: string } = {}) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => !!v) as [string, string][]).toString()
    return request<{ items: StudyEntry[] }>(`/study/entries${qs ? `?${qs}` : ''}`)
  },
  getStudyCalendar: (date_from = '', date_to = '', book = '') =>
    request<{ items: StudyEntry[] }>(`/study/calendar?date_from=${date_from}&date_to=${date_to}${book ? `&book=${encodeURIComponent(book)}` : ''}`),
  getStudyIndex: () => request<{ groups: { sector: string; ticker: string; count: number }[] }>('/study/index'),
  updateStudyEntry: (id: number, fields: Partial<StudyEntry>) =>
    request<{ ok: boolean }>(`/study/entries/${id}`, { method: 'PATCH', body: JSON.stringify(fields) }),
  deleteStudyEntry: (id: number) =>
    request<{ deleted: number }>(`/study/entries/${id}`, { method: 'DELETE' }),
  synthesizeCompany: (ticker: string) =>
    request<{ ticker: string; name: string; synthesis: string; count: number }>('/study/company/synthesize', { method: 'POST', body: JSON.stringify({ ticker }) }),

  // 알림 (히스토리 알림함 + Admin 알림 설정)
  getNotifications: (category = '', limit = 100) =>
    request<{ items: NotificationItem[] }>(`/notifications?limit=${limit}${category ? `&category=${category}` : ''}`),
  getUnreadCount: () => request<{ count: number }>('/notifications/unread-count'),
  markNotificationsRead: (ids?: number[]) =>
    request<{ ok: boolean; updated: number }>('/notifications/read', { method: 'POST', body: JSON.stringify({ ids: ids ?? null }) }),
  deleteNotification: (id: number) =>
    request<{ deleted: number }>(`/notifications/${id}`, { method: 'DELETE' }),
  getNotifySettings: () => request<{ categories: NotifyCategory[] }>('/notifications/settings'),
  setNotifySetting: (key: string, enabled: boolean) =>
    request<{ ok: boolean; key: string; enabled: boolean }>('/notifications/settings', { method: 'PUT', body: JSON.stringify({ key, enabled }) }),
  getChatHistory: (limit = 200) =>
    request<{ items: ChatMessage[] }>(`/notifications/chat?limit=${limit}`),
}

export interface NotificationItem {
  id: number
  category: string      // snapshot|news|breaking|chat|memorybook|schedule
  title: string
  message: string
  ref: string
  read: boolean
  created_at: number
}

export interface NotifyCategory {
  key: string
  label: string
  desc: string
  enabled: boolean
}

export interface ChatMessage {
  chat_id: string
  role: string          // user|assistant
  text: string
  ts: number
}

export interface StudyEntry {
  id: number
  note_id: number | null
  kind: string          // event | ticker | sector | concept
  title: string
  summary: string
  body: string
  ticker: string
  sector: string
  event_date: string
  event_kind: string    // earnings|rate|election|product|macro|other
  importance: number    // 1~5
  sentiment: string     // bull|bear|neutral
  tags: string[]
  source: string
  pinned: boolean
  archived: boolean
  created_at: number
  updated_at: number
  d_day?: number        // 캘린더 응답에만 포함
  ticker_name?: string  // 표시용 종목명 (국장=한글명, 미장=티커) — 백엔드 보강
  ticker_market?: string // 'KR' | 'US' | '' — 백엔드 보강
}

// 분석 미리보기/저장용 초안 (id 등 서버 필드 제외)
export type StudyEntryDraft = Pick<StudyEntry,
  'kind' | 'title' | 'summary' | 'body' | 'ticker' | 'sector' | 'event_date' | 'event_kind' | 'importance' | 'sentiment' | 'tags'>

// 종목 검색 결과 (보유종목 추가 팝업)
export interface StockSearchResult {
  symbol: string
  name: string
  market: 'KR' | 'US'
  exchange?: string
  type?: string
}

// 종목 시세 상세 (추가 팝업에서 선택 시)
export interface StockQuote {
  symbol: string
  name?: string
  market?: string
  current_price?: number
  day_change?: number
  day_change_pct?: number
  market_label?: string
  sector?: string
  error?: string
}

export interface AssetItem {
  id: number | null   // null = 증권(자동)
  name: string
  amount: number
  kind: string        // asset | liability
  group_name?: string // 영역(그룹)
  institution?: string // 은행/증권 기관
  horizon?: string    // current(현재) | retirement(노후)
  memo?: string
  auto?: boolean
}

export interface NetWorthSnapshot {
  date: string
  total_asset: number
  total_liability: number
  net_worth: number
  securities: number
}

export interface AssetItemSnapshot {
  date: string
  name: string
  kind: string
  amount: number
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

export interface HoldingSnapshot {
  date: string
  symbol: string
  name: string | null
  market: string | null
  quantity: number
  avg_price: number
  current_price: number
  eval_amount_krw: number
  eval_pnl_krw: number
  pnl_rate: number
}

export interface MarketIndex {
  name: string
  symbol: string
  price: number | null
  change: number | null
  change_pct: number | null
  error?: string
}

// ── 시장 수급 타입 (증권 '시장 수급' 서브탭) ─────────────────────────────────
export interface HeatTile {
  symbol: string
  label: string
  weight: number           // 타일 크기용 근사 비중 (0 = 지수 전체 칩)
  price: number | null
  change_pct: number | null
  error?: string | null
}

// 종목 히트맵 타일 (시총 가중 트리맵)
export interface HeatStock {
  symbol: string
  name: string
  sector: string
  market: 'KR' | 'US'
  yahoo: string            // 상세 차트 조회용 야후 심볼
  weight: number           // 시총 (US: $B, KR: 억원) — 타일 면적
  cap_label: string        // 표시용 시총 ("$3.6T" / "1,859.1조")
  price: number | null
  change_pct: number | null
  volume: number | null
}

export interface HeatStockGroup {
  key: string
  title: string
  stocks: HeatStock[]
}

export interface InvestorFlowRow {
  symbol: string
  name: string
  price: number
  change_pct: number
  foreign_net_eok: number  // 외국인 순매수 대금 (억원, 음수=순매도)
  org_net_eok: number      // 기관계 순매수 대금 (억원)
  foreign_net_qty: number
  org_net_qty: number
}

export interface ProgramTradeRow {
  date: string             // YYYY-MM-DD
  net_total_eok: number    // 전체 프로그램 순매수 (억원)
  net_arb_eok: number      // 차익
  net_nonarb_eok: number   // 비차익
  net_rate: number         // 거래대금 대비 %
}

export interface StockSignalRow {
  date: string
  close: number
  change_pct: number
  short_qty?: number       // 공매도 체결량
  short_ratio?: number     // 거래량 대비 공매도 비중 %
  short_eok?: number       // 공매도 대금 (억원)
  loan_qty?: number        // 신용융자 잔고 주수
  loan_rate?: number       // 신용잔고율 %
  stln_qty?: number        // 대주 잔고 주수
}

export interface EarningsRow {
  symbol: string
  name: string
  next_date: string | null   // 다음 실적 발표일
  next_eps_est: number | null
  last_date: string | null   // 최근 발표 분기
  last_eps_est: number | null
  last_eps: number | null
  surprise_pct: number | null // 어닝 서프라이즈 %
  d_day: number | null
}

export interface FGComponent {
  label: string
  score: number
  rating: string
  rating_ko: string
}

// 간이 라인 차트용 가격 히스토리 (종가 시계열)
export interface PriceHistory {
  symbol: string
  range: string
  points: [number, number][]   // [epoch_sec, close]
  error: string | null
}

// 관심종목 워치 (GET /api/quotes — watch 메타 + 실시간 시세 보강)
export interface TickerWatch {
  id: number
  symbol: string           // 전체 심볼 (005930.KS, AAPL) = 종목코드
  ticker?: string          // 접미사 제거 티커 (005930, AAPL)
  label: string            // 표시 기업명
  name?: string
  market?: string          // KR | US
  market_state?: string    // REGULAR | PRE | POST | CLOSED
  market_label?: string    // 정규장 | 프리장 | 애프터장 | 장마감
  price?: number
  change?: number
  change_pct?: number
  regular_price?: number
  prev_close?: number
  is_extended?: boolean
  currency?: string
  sector?: string          // 사용자 지정 섹터
  error?: string
}

// 사용자 계정 (ADMIN 유저 관리 + 로그인)
export interface User {
  id: number
  username: string
  password: string
  is_admin: boolean
  note: string
  active: boolean
  fixed: boolean        // 기본 sa 계정 — 수정/삭제 불가
  nickname: string      // 헤더/계정 메뉴 표시명 (v26)
}

// 보유 종목 경량 표현 (전체 Holding은 PortfolioTab 내부 타입 — 여기선 식별 필드만)
export interface PortfolioHolding {
  symbol: string
  ticker?: string
  name: string | null
  market: string           // KR | US
  sector?: string
}

// 야간 예상가 타일 (전일 종가 × 야간 미국 지수선물 변동률)
export interface NightEstimateTile {
  name: string
  code: string
  prev_close: number | null
  futures_basis: string          // 예: "나스닥100 선물"
  futures_syms: string[]
  futures_pct: number | null     // 적용한 선물 변동률(%)
  expected_price: number | null
  expected_pct: number | null
  error?: string | null
}

export interface MarketSentiment {
  available: boolean
  score?: number
  rating?: string
  label?: string
  prev_close?: number
  prev_week?: number
  prev_month?: number
  prev_year?: number
  components?: FGComponent[]
}

export interface CryptoSentiment {
  available: boolean
  score?: number
  rating?: string
  label?: string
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

  // 모바일에서 브라우저가 백그라운드로 가면 OS가 WS를 끊는다 — 미션이 끝나기 전의
  // 예기치 않은 단절은 지수 백오프로 재연결해 추적을 잃지 않는다. 서버가 미션별
  // 이벤트 큐를 유지하므로(ws.py, 5분 지연 정리) 재연결 시 놓친 이벤트도 이어받는다.
  const MAX_RETRIES = 5
  let ws: WebSocket | null = null
  let closedByClient = false
  let finished = false          // 종결 이벤트 수신 여부 — 정상 종료 후엔 재연결하지 않음
  let retries = 0
  let retryTimer: number | undefined

  const connect = () => {
    ws = new WebSocket(url)
    ws.onopen = () => { retries = 0 }
    ws.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data)
        if (data && typeof data.type === 'string') {
          if (data.type === 'mission_done' || data.type === 'cancelled' || data.type === 'error') {
            finished = true
          }
          onEvent(data as WsEvent)
        } else {
          console.warn('[WS] message without type field:', data)
        }
      } catch (err) {
        console.error('[WS] parse error:', err, e.data)
      }
    }
    // onerror 뒤에는 항상 onclose가 따라온다 — 여기서 onClose를 부르면 2중 호출
    ws.onerror = (e) => {
      console.error('[WS] error', e, { url, missionId })
    }
    ws.onclose = () => {
      if (closedByClient || finished || retries >= MAX_RETRIES) {
        onClose?.()
        return
      }
      const delay = Math.min(1000 * 2 ** retries, 5000)
      retries += 1
      retryTimer = window.setTimeout(connect, delay)
    }
  }
  connect()

  return () => {
    closedByClient = true
    if (retryTimer) clearTimeout(retryTimer)
    ws?.close()
  }
}
