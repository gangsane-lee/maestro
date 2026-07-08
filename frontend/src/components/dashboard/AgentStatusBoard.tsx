import { useState, type CSSProperties } from 'react'
import type { AgentInfo } from '../../api/client'
import { AGENT_META } from '../AgentVillage'
import { DOMAIN_META as DOMAIN, DOMAIN_ORDER } from '../../lib/domains'

// 에이전트 현황 — 캐릭터 대신 전문 상태 그리드. 도메인별 그룹 + 상태 점 + hover 상세.
// 접기 상태는 localStorage에 보존(공간 절약 요청).

const COLLAPSE_KEY = 'maestro_agentboard_collapsed'

// 상태 전용 팔레트 — 에이전트/도메인 식별 색과 구별. 모양도 다르게(실행=원, 나머지=사각).
const STATUS: Record<Status, { color: string; ko: string }> = {
  running: { color: '#f59e0b', ko: '실행 중' },   // 주황 + 펄스/글로우
  idle: { color: '#64748b', ko: '대기' },         // 중립 슬레이트(테두리)
  disabled: { color: '#3a4555', ko: '비활성' },   // 짙은 회색
}

function modelShort(m: string): string {
  if (m.includes('opus')) return 'opus'
  if (m.includes('sonnet')) return 'sonnet'
  if (m.includes('haiku')) return 'haiku'
  return m.replace('claude-', '')
}
function roleKo(role?: string): string {
  return role === 'router' ? '라우터' : role === 'orchestrator' ? '대표' : '워커'
}

type Status = 'running' | 'disabled' | 'idle'

export default function AgentStatusBoard({ agents, runningSet, disabledSet, agentDomains }: {
  agents: AgentInfo[]
  runningSet: Set<string>
  disabledSet: Set<string>
  agentDomains: Record<string, string>
}) {
  // 기본 접힘 — 명시적으로 펼친('0') 적이 없으면 접는다(공간 절약).
  const [collapsed, setCollapsed] = useState<boolean>(() => localStorage.getItem(COLLAPSE_KEY) !== '0')
  const toggle = () => setCollapsed((c) => { localStorage.setItem(COLLAPSE_KEY, c ? '0' : '1'); return !c })

  // allAgents(API) 우선, 비었으면 AGENT_META로 폴백
  const list: AgentInfo[] = agents.length > 0
    ? agents
    : Object.entries(AGENT_META).map(([name, m]) => ({
        name, description: '', model: '', tool_names: [], max_turns: 0, critical: false, domain: m.domain,
      }))

  const statusOf = (name: string): Status =>
    runningSet.has(name) ? 'running' : disabledSet.has(name) ? 'disabled' : 'idle'

  const total = list.length
  const runningN = list.filter((a) => runningSet.has(a.name)).length
  const disabledN = list.filter((a) => disabledSet.has(a.name)).length
  const idleN = Math.max(0, total - runningN - disabledN)

  const groups: Record<string, AgentInfo[]> = {}
  for (const a of list) {
    const d = agentDomains[a.name] ?? a.domain ?? 'general'
    ;(groups[d] ??= []).push(a)
  }

  // 상태 점은 '상태 전용' 팔레트 — 에이전트/도메인 식별 색과 겹치지 않게 별도 체계.
  // 도메인 식별은 그룹 헤더의 사각 색으로, 점은 오직 상태(실행/대기/비활성)만 의미.
  const dot = (s: Status): CSSProperties => ({
    width: 9, height: 9, borderRadius: s === 'running' ? '50%' : 2, flexShrink: 0,
    background: STATUS[s].color,
    boxShadow: s === 'running' ? `0 0 8px ${STATUS[s].color}` : 'none',
    border: s === 'idle' ? '1px solid var(--border)' : 'none',
    animation: s === 'running' ? 'agentPulse 1.2s ease-in-out infinite' : 'none',
  })

  return (
    <div className="section-card" style={{ padding: 0, overflow: 'hidden' }}>
      <div
        onClick={toggle}
        style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '14px 20px', cursor: 'pointer',
          borderBottom: collapsed ? 'none' : '1px solid var(--border)' }}
      >
        <h3 style={{ margin: 0 }}>에이전트 현황</h3>
        {/* 상단 요약 — 실행 중 / 대기 / 비활성 카운트 (접힌 상태에서도 한눈에) */}
        <span style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 12, color: 'var(--txt-muted)', flexWrap: 'wrap' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 5, color: runningN > 0 ? STATUS.running.color : 'var(--txt-muted)', fontWeight: runningN > 0 ? 700 : 400 }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: STATUS.running.color, boxShadow: runningN > 0 ? `0 0 6px ${STATUS.running.color}` : 'none' }} />실행 {runningN}
          </span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 8, height: 8, borderRadius: 2, background: STATUS.idle.color, border: '1px solid var(--border)' }} />대기 {idleN}
          </span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 8, height: 8, borderRadius: 2, background: STATUS.disabled.color }} />비활성 {disabledN}
          </span>
          <span style={{ color: 'var(--txt-dim)' }}>· 총 {total}</span>
        </span>
        <span style={{ marginLeft: 'auto', color: 'var(--txt-muted)', fontSize: 13 }}>{collapsed ? '▼ 펼치기' : '▲ 접기'}</span>
      </div>

      {!collapsed && (
        <div style={{ padding: '12px 16px 16px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {DOMAIN_ORDER.filter((d) => groups[d]?.length).map((d) => {
            const meta = DOMAIN[d] ?? { ko: d, color: '#94a3b8' }
            return (
              <div key={d}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                  <span style={{ width: 9, height: 9, borderRadius: 2, background: meta.color }} />
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--txt-muted)', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                    {meta.ko} · {groups[d].length}
                  </span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8 }}>
                  {groups[d].map((a) => {
                    const s = statusOf(a.name)
                    const off = s === 'disabled'
                    return (
                      <div key={a.name}
                        title={`${a.name}${a.description ? '\n' + a.description : ''}${a.model ? '\n모델: ' + modelShort(a.model) : ''}\n역할: ${roleKo(a.role)}${a.max_turns ? ' · 최대 ' + a.max_turns + '턴' : ''}\n상태: ${s === 'running' ? '실행 중' : off ? '비활성' : '대기'}`}
                        style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 11px', borderRadius: 9,
                          background: s === 'running' ? 'rgba(245,158,11,0.08)' : 'var(--bg-surface)',
                          border: `1px solid ${s === 'running' ? 'rgba(245,158,11,0.4)' : 'var(--border)'}`,
                          opacity: off ? 0.5 : 1, cursor: 'default', minWidth: 0 }}>
                        <span style={dot(s)} />
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 600, color: off ? 'var(--txt-dim)' : 'var(--txt)',
                            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.name}</div>
                          <div style={{ fontSize: 10, color: 'var(--txt-dim)', display: 'flex', gap: 5 }}>
                            <span>{roleKo(a.role)}</span>
                            {a.model && <span>· {modelShort(a.model)}</span>}
                          </div>
                        </div>
                        {s === 'running' && <span style={{ fontSize: 9, fontWeight: 700, color: STATUS.running.color }}>RUN</span>}
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
          <div style={{ display: 'flex', gap: 16, fontSize: 11, color: 'var(--txt-muted)', marginTop: 2 }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}><span style={{ width: 9, height: 9, borderRadius: '50%', background: STATUS.running.color, boxShadow: `0 0 6px ${STATUS.running.color}` }} />실행 중</span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}><span style={{ width: 9, height: 9, borderRadius: 2, background: STATUS.idle.color, border: '1px solid var(--border)' }} />대기</span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}><span style={{ width: 9, height: 9, borderRadius: 2, background: STATUS.disabled.color }} />비활성</span>
            <span style={{ color: 'var(--txt-dim)' }}>· 상태 색은 에이전트 식별 색과 별개입니다</span>
            <span style={{ marginLeft: 'auto', color: 'var(--txt-dim)' }}>마우스를 올리면 상세 정보가 표시됩니다</span>
          </div>
        </div>
      )}
    </div>
  )
}
