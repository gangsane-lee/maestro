import { useEffect, useMemo, useRef } from 'react'

// AgentVillage — 2D 에이전트 오피스.
// 에이전트 15종이 귀여운 사람 캐릭터로 표시된다.
// - 대기: 라운지(우측)에서 랜덤 웨이포인트로 걸어다니거나 잠시 쉼
// - 작업 시작: 자기 책상(좌측 작업 공간)으로 걸어가 타이핑
// - 작업 종료: 다시 라운지로 걸어 나와 배회
// 렌더 성능을 위해 위치 업데이트는 React state가 아닌 rAF + DOM transform으로 처리.

export const AGENT_META: Record<string, { color: string; label: string; domain: string }> = {
  // 라우터 (분류 전담)
  mission_router: { color: '#e2e8f0', label: 'Router',    domain: 'general' },
  // 카테고리 대표 (오케스트레이터 4종)
  general_orch:  { color: '#facc15', label: 'Gen Orch',  domain: 'general' },
  dev_orch:      { color: '#f59e0b', label: 'Dev Orch',  domain: 'dev' },
  invest_orch:   { color: '#e879f9', label: 'Inv Orch',  domain: 'invest' },
  wealth_orch:   { color: '#fb7185', label: 'Wlth Orch', domain: 'wealth' },
  // 일반
  general:        { color: '#94a3b8', label: 'General',   domain: 'general' },
  researcher:     { color: '#2dd4bf', label: 'Research',  domain: 'general' },
  writer:         { color: '#c084fc', label: 'Writer',    domain: 'general' },
  data_analyst:     { color: '#06b6d4', label: 'Data',      domain: 'general' },
  domain_expert:    { color: '#eab308', label: 'Expert',    domain: 'general' },
  decision_planner: { color: '#f97316', label: 'Decision',  domain: 'general' },
  // 코딩
  frontend:      { color: '#60a5fa', label: 'Frontend',  domain: 'dev' },
  backend:       { color: '#818cf8', label: 'Backend',   domain: 'dev' },
  database:      { color: '#34d399', label: 'Database',  domain: 'dev' },
  devops:        { color: '#fb923c', label: 'DevOps',    domain: 'dev' },
  tester:        { color: '#f472b6', label: 'Tester',    domain: 'dev' },
  code_reviewer: { color: '#f43f5e', label: 'Reviewer',  domain: 'dev' },
  docs_writer:   { color: '#84cc16', label: 'Docs',      domain: 'dev' },
  // 주식
  market_data:   { color: '#fbbf24', label: 'Market',    domain: 'invest' },
  strategy:      { color: '#a78bfa', label: 'Strategy',  domain: 'invest' },
  backtester:    { color: '#38bdf8', label: 'Backtest',  domain: 'invest' },
  risk_manager:  { color: '#f87171', label: 'Risk Mgr',  domain: 'invest' },
  reporter:      { color: '#4ade80', label: 'Reporter',  domain: 'invest' },
  equity_analyst:    { color: '#fcd34d', label: 'Equity',  domain: 'invest' },
  technical_analyst: { color: '#7dd3fc', label: 'Technical', domain: 'invest' },
  // 자산관리
  portfolio_manager: { color: '#10b981', label: 'Portfolio', domain: 'wealth' },
  budget_planner:    { color: '#22d3ee', label: 'Budget',    domain: 'wealth' },
  tax_advisor:       { color: '#a3e635', label: 'Tax',       domain: 'wealth' },
}

const AGENT_NAMES = Object.keys(AGENT_META)

// 머리카락 색 바리에이션 (캐릭터마다 다르게)
const HAIR_COLORS = ['#3f3026', '#1f2430', '#5b3a29', '#704a32', '#2d2438', '#4a3328']
// 피부 톤 약간씩 다르게
const SKIN_TONES = ['#ffd9b3', '#f8ceA2', '#ffe0c2']

// ── 씬 좌표 (0..1 정규화, 렌더 시 컨테이너 크기에 곱함) ─────────────────────
const SCENE_H = 340
const CHAR_W = 34
const CHAR_H = 50

// 작업 공간(좌) / 라운지(우) — 책상 수는 에이전트 수에 맞춰 행이 자동 증가
const DESK_COLS = 6
const DESK_ROWS = Math.ceil(AGENT_NAMES.length / DESK_COLS)
const WORK_X0 = 0.035, WORK_X1 = 0.47
const WORK_Y0 = 0.16, WORK_Y1 = 0.82
const LOUNGE_X0 = 0.56, LOUNGE_X1 = 0.95
const LOUNGE_Y0 = 0.22, LOUNGE_Y1 = 0.82

// ── 포탈 게이트 — 두 존 사이 유일한 통로 ────────────────────────────────────
// 존을 건너는 이동은 반드시 포탈을 경유한다 (벽을 그냥 가로지르지 않음).
const GATE_X = 0.515                       // 경계선(벽) x — 이 선을 기준으로 존 판정
const PORTAL = { x: GATE_X, y: 0.55 }      // 포탈 중심
const PORTAL_IN_X = 0.472                  // 작업존 쪽 진입점
const PORTAL_OUT_X = 0.558                 // 라운지 쪽 진입점
const PORTAL_NEAR = 0.05                   // 통과 연출 반경

/** 목표가 반대편 존이면 포탈 경유 웨이포인트를 깐다. 같은 존이면 직행. */
function setCourse(c: CharState, target: { x: number; y: number }): void {
  const crosses = (c.x < GATE_X) !== (target.x < GATE_X)
  if (crosses) {
    const fromWork = c.x < GATE_X
    c.tx = fromWork ? PORTAL_IN_X : PORTAL_OUT_X
    c.ty = PORTAL.y
    c.route = [
      { x: fromWork ? PORTAL_OUT_X : PORTAL_IN_X, y: PORTAL.y },
      target,
    ]
  } else {
    c.tx = target.x
    c.ty = target.y
    c.route = []
  }
}

function deskPos(i: number): { x: number; y: number } {
  const col = i % DESK_COLS
  const row = Math.floor(i / DESK_COLS)
  return {
    x: WORK_X0 + (col + 0.5) * ((WORK_X1 - WORK_X0) / DESK_COLS),
    y: WORK_Y0 + (row + 0.5) * ((WORK_Y1 - WORK_Y0) / DESK_ROWS),
  }
}

function randLounge(): { x: number; y: number } {
  return {
    x: LOUNGE_X0 + Math.random() * (LOUNGE_X1 - LOUNGE_X0),
    y: LOUNGE_Y0 + Math.random() * (LOUNGE_Y1 - LOUNGE_Y0),
  }
}

// ── 캐릭터 상태 머신 ─────────────────────────────────────────────────────────
type Mode = 'idle' | 'walk' | 'work' | 'toDesk' | 'toLounge' | 'sleep'

interface CharState {
  name: string
  x: number; y: number          // 현재 위치 (정규화)
  tx: number; ty: number        // 목표 위치
  route: { x: number; y: number }[]  // 남은 웨이포인트 (포탈 경유 경로)
  mode: Mode
  waitUntil: number             // idle 휴식 종료 시각 (ms)
  speed: number                 // 정규화 단위/초
  el: HTMLDivElement | null
}

const WALK_MODES: Mode[] = ['walk', 'toDesk', 'toLounge']

// ── 캐릭터 SVG (치비 스타일) ─────────────────────────────────────────────────
function CharacterSvg({ color, hair, skin }: { color: string; hair: string; skin: string }) {
  return (
    <svg className="char-svg" width={CHAR_W} height={CHAR_H} viewBox="0 0 34 50">
      {/* 그림자 */}
      <ellipse cx="17" cy="47.5" rx="9" ry="2.5" fill="rgba(0,0,0,0.35)" />
      {/* 다리 */}
      <g className="leg leg-l">
        <rect x="12" y="36" width="4.5" height="9" rx="2" fill="#2b3450" />
        <ellipse cx="14.2" cy="45.6" rx="3" ry="1.8" fill="#1c2236" />
      </g>
      <g className="leg leg-r">
        <rect x="17.5" y="36" width="4.5" height="9" rx="2" fill="#2b3450" />
        <ellipse cx="19.8" cy="45.6" rx="3" ry="1.8" fill="#1c2236" />
      </g>
      {/* 몸통 (에이전트 색 후드티) */}
      <rect x="8.5" y="24" width="17" height="14.5" rx="6" fill={color} />
      <rect x="8.5" y="24" width="17" height="14.5" rx="6" fill="rgba(255,255,255,0.12)" />
      <rect x="8.5" y="30" width="17" height="8.5" rx="5" fill={color} />
      {/* 팔 */}
      <g className="arm arm-l">
        <rect x="5.5" y="25.5" width="4.5" height="9.5" rx="2.2" fill={color} />
        <circle cx="7.8" cy="35.2" r="2" fill={skin} />
      </g>
      <g className="arm arm-r">
        <rect x="24" y="25.5" width="4.5" height="9.5" rx="2.2" fill={color} />
        <circle cx="26.2" cy="35.2" r="2" fill={skin} />
      </g>
      {/* 머리 (크고 둥글게) */}
      <circle cx="17" cy="13.5" r="11" fill={skin} />
      {/* 머리카락 (윗머리 + 옆머리) */}
      <path d="M 6 13 A 11 11 0 0 1 28 13 L 28 10.5 A 11.2 11.2 0 0 0 6 10.5 Z" fill={hair} />
      <path d="M 6 12.8 Q 6 6 12 3.6 Q 17 1.6 22 3.6 Q 28 6 28 12.8 Q 26 8.2 21.5 7.2 Q 17 6.4 12.5 7.2 Q 8 8.2 6 12.8 Z" fill={hair} />
      {/* 눈 */}
      <g className="eyes">
        <circle cx="12.8" cy="15" r="1.7" fill="#23262e" />
        <circle cx="21.2" cy="15" r="1.7" fill="#23262e" />
        <circle cx="13.4" cy="14.4" r="0.55" fill="#fff" />
        <circle cx="21.8" cy="14.4" r="0.55" fill="#fff" />
      </g>
      {/* 볼터치 */}
      <ellipse cx="10.4" cy="18.4" rx="1.9" ry="1.1" fill="rgba(255,128,140,0.45)" />
      <ellipse cx="23.6" cy="18.4" rx="1.9" ry="1.1" fill="rgba(255,128,140,0.45)" />
      {/* 입 */}
      <path className="mouth" d="M 15.4 19.6 Q 17 21.2 18.6 19.6" stroke="#23262e" strokeWidth="1" fill="none" strokeLinecap="round" />
    </svg>
  )
}

// 책상 SVG — busy면 모니터가 켜지고 은은한 빛
function DeskSvg({ busy }: { busy: boolean }) {
  return (
    <svg width="46" height="30" viewBox="0 0 46 30">
      {busy && <ellipse cx="23" cy="11" rx="16" ry="9" fill="rgba(125,211,252,0.16)" />}
      <rect x="2" y="14" width="42" height="4" rx="2" fill="#3b4663" />
      <rect x="5" y="18" width="3.5" height="11" rx="1.5" fill="#2b3450" />
      <rect x="37.5" y="18" width="3.5" height="11" rx="1.5" fill="#2b3450" />
      {/* 노트북 — busy면 화면 점등 + 코드 라인 */}
      <rect x="16" y="6" width="14" height="8.5" rx="1.2" fill="#566180" />
      <rect x="17.2" y="7.2" width="11.6" height="6" rx="0.8" fill={busy ? '#bfe9ff' : '#23304a'} opacity={busy ? 1 : 0.9} />
      {busy && (
        <g opacity="0.75">
          <rect x="18.2" y="8.4" width="6" height="0.9" rx="0.4" fill="#2563eb" />
          <rect x="18.2" y="10" width="9" height="0.9" rx="0.4" fill="#7c3aed" />
          <rect x="18.2" y="11.6" width="4.5" height="0.9" rx="0.4" fill="#059669" />
        </g>
      )}
      <rect x="14.5" y="13.6" width="17" height="1.8" rx="0.9" fill="#475579" />
      {/* 머그컵 */}
      <rect x="34" y="10.5" width="3.2" height="3.6" rx="0.8" fill={busy ? '#f59e0b' : '#4b5878'} />
    </svg>
  )
}

// 라운지 소품 — 소파
function SofaSvg() {
  return (
    <svg width="86" height="44" viewBox="0 0 86 44">
      <rect x="4" y="8" width="78" height="22" rx="8" fill="#5b4a8a" />
      <rect x="4" y="18" width="78" height="16" rx="7" fill="#6d59a3" />
      <rect x="0" y="14" width="12" height="22" rx="5" fill="#5b4a8a" />
      <rect x="74" y="14" width="12" height="22" rx="5" fill="#5b4a8a" />
      <rect x="10" y="20" width="30" height="11" rx="4" fill="#7e6ab8" />
      <rect x="44" y="20" width="30" height="11" rx="4" fill="#7e6ab8" />
      <rect x="8" y="36" width="5" height="6" rx="2" fill="#3d3260" />
      <rect x="73" y="36" width="5" height="6" rx="2" fill="#3d3260" />
      {/* 쿠션 */}
      <rect x="14" y="14" width="13" height="9" rx="3.5" fill="#fbbf24" opacity="0.85" />
      <rect x="59" y="14" width="13" height="9" rx="3.5" fill="#38bdf8" opacity="0.85" />
    </svg>
  )
}

// 라운지 소품 — 커피 테이블
function CoffeeTableSvg() {
  return (
    <svg width="52" height="26" viewBox="0 0 52 26">
      <ellipse cx="26" cy="9" rx="24" ry="7.5" fill="#7a5c3e" />
      <ellipse cx="26" cy="7.5" rx="24" ry="7.5" fill="#94714d" />
      <rect x="10" y="14" width="3.5" height="10" rx="1.5" fill="#5d4630" />
      <rect x="38.5" y="14" width="3.5" height="10" rx="1.5" fill="#5d4630" />
      {/* 컵 + 책 */}
      <rect x="20" y="2.5" width="4" height="4.5" rx="1" fill="#f8fafc" />
      <rect x="29" y="3" width="8" height="2" rx="0.8" fill="#ef4444" />
      <rect x="30" y="1.2" width="8" height="2" rx="0.8" fill="#3b82f6" />
    </svg>
  )
}

// 화분
function PlantSvg({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size * 1.25} viewBox="0 0 30 38">
      <path d="M15 18 Q 7 12 8 3 Q 15 7 15 18" fill="#34d399" />
      <path d="M15 18 Q 23 12 22 3 Q 15 7 15 18" fill="#10b981" />
      <path d="M15 20 Q 15 8 15 2 Q 17 9 15 20" fill="#6ee7b7" />
      <path d="M9 24 L 21 24 L 19 36 L 11 36 Z" fill="#b4593a" />
      <rect x="8" y="22" width="14" height="3.5" rx="1.5" fill="#cf6a45" />
    </svg>
  )
}

// 포탈 게이트 — 두 존 사이 통로. 다층 구조로 3D 깊이감:
// 바닥 발광 플랫폼(원근 타원) → 뒤쪽 링(작고 어두움) → 소용돌이 코어 2겹(역방향
// 회전) → 앞쪽 베벨 프레임(밝음) → 부유 에너지 파티클.
function PortalSvg() {
  return (
    <svg width="74" height="116" viewBox="0 0 74 116">
      <defs>
        <radialGradient id="ptCore" cx="50%" cy="50%" r="62%">
          <stop offset="0%" stopColor="rgba(196,181,253,0.9)" />
          <stop offset="34%" stopColor="rgba(139,92,246,0.55)" />
          <stop offset="70%" stopColor="rgba(59,130,246,0.25)" />
          <stop offset="100%" stopColor="rgba(59,130,246,0)" />
        </radialGradient>
        <radialGradient id="ptSwirl" cx="38%" cy="42%" r="65%">
          <stop offset="0%" stopColor="rgba(255,255,255,0.55)" />
          <stop offset="38%" stopColor="rgba(167,139,250,0.3)" />
          <stop offset="100%" stopColor="rgba(167,139,250,0)" />
        </radialGradient>
        <linearGradient id="ptFrame" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#bae6fd" />
          <stop offset="45%" stopColor="#818cf8" />
          <stop offset="100%" stopColor="#6d28d9" />
        </linearGradient>
        <linearGradient id="ptFrameHl" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="rgba(255,255,255,0.85)" />
          <stop offset="100%" stopColor="rgba(255,255,255,0)" />
        </linearGradient>
        <radialGradient id="ptFloor" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="rgba(139,92,246,0.5)" />
          <stop offset="60%" stopColor="rgba(96,165,250,0.18)" />
          <stop offset="100%" stopColor="rgba(96,165,250,0)" />
        </radialGradient>
      </defs>

      {/* 바닥 발광 플랫폼 — 원근 타원 + 동심 링 */}
      <g className="portal-floor">
        <ellipse cx="37" cy="104" rx="30" ry="9" fill="url(#ptFloor)" />
        <ellipse cx="37" cy="104" rx="24" ry="7" fill="none" stroke="rgba(167,139,250,0.4)" strokeWidth="1" />
        <ellipse className="portal-ripple" cx="37" cy="104" rx="16" ry="4.8" fill="none" stroke="rgba(196,181,253,0.55)" strokeWidth="1.2" />
        <ellipse cx="37" cy="104" rx="9" ry="2.6" fill="rgba(196,181,253,0.25)" />
      </g>

      {/* 뒤쪽 링 — 멀리 있는 게이트 출구 (작고 어두워 터널 깊이감) */}
      <ellipse cx="37" cy="56" rx="13" ry="28" fill="rgba(15,23,42,0.55)"
        stroke="rgba(109,40,217,0.55)" strokeWidth="1.6" />

      {/* 소용돌이 코어 — 2겹 역방향 회전 */}
      <ellipse className="portal-core" cx="37" cy="56" rx="17" ry="36" fill="url(#ptCore)" />
      <ellipse className="portal-swirl-a" cx="37" cy="56" rx="14" ry="31" fill="url(#ptSwirl)" />
      <ellipse className="portal-swirl-b" cx="37" cy="56" rx="11" ry="25" fill="url(#ptSwirl)" opacity="0.7" />

      {/* 앞쪽 베벨 프레임 — 본체 + 하이라이트 + 내측 림 */}
      <ellipse cx="37" cy="56" rx="21" ry="42" fill="none" stroke="url(#ptFrame)" strokeWidth="3.6" />
      <ellipse cx="37" cy="56" rx="21" ry="42" fill="none" stroke="url(#ptFrameHl)" strokeWidth="1.1" opacity="0.8" />
      <ellipse className="portal-inner-ring" cx="37" cy="56" rx="17.5" ry="37" fill="none"
        stroke="rgba(186,230,253,0.55)" strokeWidth="1" strokeDasharray="5 8" />

      {/* 프레임 보석 램프 (상/하) */}
      <circle className="portal-lamp" cx="37" cy="13" r="3.2" fill="#c4b5fd" />
      <circle className="portal-lamp" cx="37" cy="99" r="2.2" fill="#7dd3fc" style={{ animationDelay: '-1.4s' }} />

      {/* 부유 에너지 파티클 */}
      <circle className="portal-p p1" cx="18" cy="70" r="1.7" fill="#bae6fd" />
      <circle className="portal-p p2" cx="56" cy="48" r="1.3" fill="#c4b5fd" />
      <circle className="portal-p p3" cx="22" cy="34" r="1.1" fill="#a5b4fc" />
      <circle className="portal-p p4" cx="54" cy="80" r="1.5" fill="#93c5fd" />
    </svg>
  )
}

// 창문 (라운지 벽)
function WindowSvg() {
  return (
    <svg width="64" height="46" viewBox="0 0 64 46">
      <rect x="0" y="0" width="64" height="46" rx="4" fill="#2b3450" />
      <rect x="3" y="3" width="58" height="40" rx="2.5" fill="url(#skyGrad)" />
      <defs>
        <linearGradient id="skyGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#1e3a5f" />
          <stop offset="100%" stopColor="#3b5a86" />
        </linearGradient>
      </defs>
      <circle cx="46" cy="12" r="5" fill="#fde68a" opacity="0.9" />
      <ellipse cx="20" cy="16" rx="8" ry="3" fill="rgba(255,255,255,0.25)" />
      <ellipse cx="34" cy="26" rx="10" ry="3.2" fill="rgba(255,255,255,0.18)" />
      <rect x="30.5" y="3" width="3" height="40" fill="#2b3450" />
      <rect x="3" y="21.5" width="58" height="3" fill="#2b3450" />
    </svg>
  )
}

// 캐릭터 위치·상태는 모듈 레벨에 보관 — 라우트 전환으로 컴포넌트가 리마운트돼도
// 작업 중인 캐릭터는 책상에 그대로 있고, 퇴근한 캐릭터는 이미 라운지에 있다.
// (전역 작업 현황은 App의 ActiveMissionsContext.runningAgents — 헤더 상태바와 동일 소스)
let _persistentChars: CharState[] | null = null

function getChars(): CharState[] {
  if (_persistentChars === null || _persistentChars.length !== AGENT_NAMES.length) {
    _persistentChars = AGENT_NAMES.map((name) => {
      const p = randLounge()
      return {
        name,
        x: p.x, y: p.y, tx: p.x, ty: p.y,
        route: [],
        mode: 'idle' as Mode,
        waitUntil: performance.now() + Math.random() * 3000,
        speed: 0.055 + Math.random() * 0.025,
        el: null,
      }
    })
  }
  return _persistentChars
}

// ── 메인 컴포넌트 ────────────────────────────────────────────────────────────
export default function AgentVillage({ runningSet, disabledSet }: {
  runningSet: Set<string>
  disabledSet: Set<string>
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const portalRef = useRef<HTMLDivElement>(null)
  const charsRef = useRef<CharState[]>(getChars())
  const runningRef = useRef<Set<string>>(runningSet)
  const disabledRef = useRef<Set<string>>(disabledSet)
  // 마운트 직후 첫 동기화는 "걷기" 대신 즉시 배치 — 다른 탭에 있는 동안 일어난
  // 변화(출근/퇴근)는 이미 끝난 일이므로 재생하지 않는다.
  const firstSync = useRef(true)

  // running/disabled 변화 → 목표 전환
  useEffect(() => {
    const teleport = firstSync.current
    firstSync.current = false
    runningRef.current = runningSet
    disabledRef.current = disabledSet
    const now = performance.now()

    for (const c of charsRef.current) {
      const running = runningSet.has(c.name)
      const disabled = disabledSet.has(c.name)
      if (disabled) {
        c.mode = 'sleep'
        continue
      }
      if (running && c.mode !== 'work' && c.mode !== 'toDesk') {
        const d = deskPos(AGENT_NAMES.indexOf(c.name))
        if (teleport) {
          // 이미 작업 중이던 에이전트 — 책상에 바로 앉아 있는 상태로 복원
          c.x = d.x; c.y = d.y - 0.045
          c.tx = c.x; c.ty = c.y
          c.route = []
          c.mode = 'work'
        } else {
          // 라이브로 작업 시작 — 포탈을 지나 책상으로 걸어가는 연출
          setCourse(c, { x: d.x, y: d.y - 0.045 })
          c.mode = 'toDesk'
        }
      } else if (!running && (c.mode === 'work' || c.mode === 'toDesk')) {
        const p = randLounge()
        if (teleport) {
          // 다른 탭에 있는 동안 작업이 끝난 에이전트 — 이미 라운지에 있음
          c.x = p.x; c.y = p.y
          c.tx = p.x; c.ty = p.y
          c.route = []
          c.mode = 'idle'
          c.waitUntil = now + 1000 + Math.random() * 3000
        } else {
          setCourse(c, p)
          c.mode = 'toLounge'
        }
      } else if (!running && c.mode === 'sleep') {
        c.mode = 'idle'
        c.waitUntil = now + 1000
      }
    }
  }, [runningSet, disabledSet])

  // rAF 이동 루프
  useEffect(() => {
    let raf = 0
    let last = performance.now()

    const step = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      const box = containerRef.current
      const W = box?.clientWidth ?? 800

      let anyNearPortal = false
      for (const c of charsRef.current) {
        if (c.mode === 'idle' && now >= c.waitUntil) {
          const p = randLounge()
          c.tx = p.x; c.ty = p.y
          c.route = []
          c.mode = 'walk'
        }

        let moving = false
        if (WALK_MODES.includes(c.mode)) {
          const dx = c.tx - c.x
          const dy = c.ty - c.y
          const dist = Math.hypot(dx, dy)
          const stepLen = c.speed * dt * (c.mode === 'toDesk' ? 1.6 : 1) // 출근은 빠르게
          if (dist <= stepLen) {
            c.x = c.tx; c.y = c.ty
            const next = c.route.shift()
            if (next) {
              // 포탈 경유 — 다음 웨이포인트로 계속
              c.tx = next.x; c.ty = next.y
              moving = true
            } else if (c.mode === 'toDesk') {
              c.mode = 'work'
            } else {
              c.mode = 'idle'
              c.waitUntil = now + 1200 + Math.random() * 3800
            }
          } else {
            c.x += (dx / dist) * stepLen
            c.y += (dy / dist) * stepLen
            moving = true
            if (c.el && Math.abs(dx) > 0.004) {
              c.el.dataset.dir = dx < 0 ? 'left' : 'right'
            }
          }
        }

        // 포탈 근접 — 통과 중인 캐릭터는 빨려드는 연출, 포탈은 글로우 증폭
        const nearPortal = moving
          && Math.hypot(c.x - PORTAL.x, c.y - PORTAL.y) < PORTAL_NEAR
        if (nearPortal) anyNearPortal = true

        if (c.el) {
          const px = c.x * W - CHAR_W / 2
          const py = c.y * SCENE_H - CHAR_H + 6
          c.el.style.transform = `translate(${px}px, ${py}px)`
          c.el.style.zIndex = String(100 + Math.round(c.y * 100))
          const state = c.mode === 'work' ? 'working'
            : c.mode === 'sleep' ? 'sleeping'
            : moving ? 'walking' : 'idle'
          if (c.el.dataset.state !== state) c.el.dataset.state = state
          const portalFlag = nearPortal ? '1' : ''
          if ((c.el.dataset.portal ?? '') !== portalFlag) {
            if (portalFlag) c.el.dataset.portal = '1'
            else delete c.el.dataset.portal
          }
        }
      }
      if (portalRef.current) {
        portalRef.current.classList.toggle('active', anyNearPortal)
      }
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [])

  const charVisuals = useMemo(() => AGENT_NAMES.map((name, i) => ({
    name,
    meta: AGENT_META[name],
    hair: HAIR_COLORS[i % HAIR_COLORS.length],
    skin: SKIN_TONES[i % SKIN_TONES.length],
  })), [])

  return (
    <div ref={containerRef} className="agent-village" style={{ height: SCENE_H }}>
      {/* 작업 공간 (타일 바닥) */}
      <div className="village-zone village-workzone">
        <div className="village-zone-label">💼 작업 공간</div>
      </div>

      {/* 책상 (좌표가 컨테이너 기준이므로 zone 밖에 직접 배치) */}
      {AGENT_NAMES.map((name, i) => {
        const d = deskPos(i)
        const busy = runningSet.has(name)
        return (
          <div
            key={`desk-${name}`}
            className={`village-desk${busy ? ' busy' : ''}`}
            style={{ left: `${d.x * 100}%`, top: d.y * SCENE_H + 4 }}
          >
            <DeskSvg busy={busy} />
          </div>
        )
      })}

      {/* 라운지 (카펫 바닥 + 가구) */}
      <div className="village-zone village-lounge">
        <div className="village-zone-label">🛋 대기 라운지</div>
        <div className="village-rug" />
        <span className="village-prop" style={{ left: '16%', top: 22 }}><WindowSvg /></span>
        <span className="village-prop" style={{ right: '12%', top: 24 }}><WindowSvg /></span>
        <span className="village-prop" style={{ left: '6%', bottom: 38 }}><SofaSvg /></span>
        <span className="village-prop" style={{ left: '14%', bottom: 12 }}><CoffeeTableSvg /></span>
        <span className="village-prop" style={{ right: '4%', bottom: 10 }}><PlantSvg /></span>
        <span className="village-prop" style={{ right: '6%', bottom: 52 }}><PlantSvg size={22} /></span>
      </div>

      {/* 두 존 사이 벽 + 포탈 게이트 (유일한 통로) */}
      <div
        className="village-wall"
        style={{ left: `${GATE_X * 100}%`, top: 14, height: PORTAL.y * SCENE_H - 62 }}
      />
      <div
        className="village-wall"
        style={{
          left: `${GATE_X * 100}%`,
          top: PORTAL.y * SCENE_H + 48,
          height: SCENE_H - (PORTAL.y * SCENE_H + 48) - 10,
        }}
      />
      <div
        ref={portalRef}
        className="village-portal"
        style={{
          left: `${PORTAL.x * 100}%`,
          top: PORTAL.y * SCENE_H,
          zIndex: 100 + Math.round(PORTAL.y * 100),
        }}
      >
        <PortalSvg />
      </div>

      {/* 은은한 조명 비네트 */}
      <div className="village-vignette" />

      {/* 캐릭터들 */}
      {charVisuals.map(({ name, meta, hair, skin }) => {
        const disabled = disabledSet.has(name)
        return (
          <div
            key={name}
            className="agent-char"
            data-state="idle"
            data-dir="right"
            ref={(el) => {
              const c = charsRef.current.find((s) => s.name === name)
              if (c) c.el = el
            }}
            style={{ width: CHAR_W, opacity: disabled ? 0.35 : 1, filter: disabled ? 'grayscale(0.9)' : 'none' }}
            title={`${meta.label} (${meta.domain})`}
          >
            <div className="char-bubble">
              <span /><span /><span />
            </div>
            <div className="char-zzz">💤</div>
            <div className="char-flip">
              <CharacterSvg color={meta.color} hair={hair} skin={skin} />
            </div>
            <div className="char-name" style={{ color: meta.color }}>{meta.label}</div>
          </div>
        )
      })}
    </div>
  )
}
