import Button from 'devextreme-react/button'
import LoadIndicator from 'devextreme-react/load-indicator'
import Popup from 'devextreme-react/popup'
import TextArea from 'devextreme-react/text-area'
import { useContext, useEffect, useMemo, useState } from 'react'
import { ActiveMissionsContext } from '../App'
import { api, AgentInfo } from '../api/client'
import LoadingOverlay from '../components/LoadingOverlay'
import { STORAGE_KEYS, getJSON, setJSON } from '../lib/storage'
import { useEsc } from '../lib/useEsc'

const MODEL_SHORT: Record<string, string> = {
  'claude-opus-4-8':           'opus',
  'claude-sonnet-4-6':         'sonnet',
  'claude-haiku-4-5-20251001': 'haiku',
}

function loadDisabled(): string[] {
  const arr = getJSON<string[]>(STORAGE_KEYS.disabledAgents, [])
  return Array.isArray(arr) ? arr : []
}

type DomainFilter = 'all' | 'general' | 'dev' | 'invest' | 'wealth'

// 카테고리 메타 (계층도용)
const DOMAIN_META: Record<string, { label: string; color: string; icon: string }> = {
  general: { label: '일반',     color: '#facc15', icon: '🧭' },
  dev:     { label: '코딩',     color: '#60a5fa', icon: '💻' },
  invest:  { label: '주식',     color: '#a78bfa', icon: '📈' },
  wealth:  { label: '자산관리', color: '#34d399', icon: '💰' },
}
const DOMAIN_ORDER = ['general', 'dev', 'invest', 'wealth']

export default function Agents() {
  const [agents,     setAgents]     = useState<AgentInfo[]>([])
  const [disabled,   setDisabled]   = useState<string[]>(() => loadDisabled())
  const [filter,     setFilter]     = useState<DomainFilter>('all')
  const [view,       setView]       = useState<'tree' | 'grid'>('tree')
  // 계층도에서 펼친 카테고리 — 기본은 모든 영역 펼침
  const [openDomains, setOpenDomains] = useState<Set<string>>(() => new Set(DOMAIN_ORDER))
  const [selected,   setSelected]   = useState<AgentInfo | null>(null) // 클릭한 에이전트 상세
  const [runTarget,  setRunTarget]  = useState<AgentInfo | null>(null)
  const [task,       setTask]       = useState('')
  const [result,     setResult]     = useState<string | null>(null)
  const [running,    setRunning]    = useState(false)

  const { runningAgents } = useContext(ActiveMissionsContext)

  const [lockedSet, setLockedSet] = useState<Set<string>>(new Set())

  // 상세/실행 팝업 ESC로 닫기
  useEsc(!!selected, () => setSelected(null))
  useEsc(!!runTarget, () => setRunTarget(null))

  const [loading, setLoading] = useState(true)
  useEffect(() => {
    api.listAgents().then(setAgents).catch(() => { /* 표시 단계에서 빈 목록 */ }).finally(() => setLoading(false))
    // 백엔드가 비활성 상태의 source of truth — locked 목록 + 현재 비활성 동기화
    api.getDisabledAgents().then((d) => {
      setLockedSet(new Set(d.locked))
      setDisabled(d.disabled)
      setJSON(STORAGE_KEYS.disabledAgents, d.disabled)
    }).catch(() => {})
  }, [])

  // 역할별 분류
  const router = useMemo(() => agents.find((a) => a.role === 'router'), [agents])
  const byDomain = useMemo(() => {
    const m: Record<string, { orch?: AgentInfo; workers: AgentInfo[] }> = {}
    for (const d of DOMAIN_ORDER) m[d] = { workers: [] }
    for (const a of agents) {
      if (a.role === 'router') continue
      const slot = m[a.domain] ?? (m[a.domain] = { workers: [] })
      if (a.role === 'orchestrator') slot.orch = a
      else slot.workers.push(a)
    }
    return m
  }, [agents])

  const toggleDisabled = (name: string) => {
    if (lockedSet.has(name)) return  // 필수 에이전트는 비활성화 불가
    setDisabled((prev) => {
      const next = prev.includes(name)
        ? prev.filter((n) => n !== name)
        : [...prev, name]
      setJSON(STORAGE_KEYS.disabledAgents, next)
      // 백엔드 영속 + 라우팅 강제 (서버 정규화 결과로 재동기화)
      api.setDisabledAgents(next)
        .then((r) => { setDisabled(r.disabled); setJSON(STORAGE_KEYS.disabledAgents, r.disabled) })
        .catch(() => {})
      return next
    })
  }

  const handleRun = async () => {
    if (!runTarget || !task.trim()) return
    setRunning(true)
    setResult(null)
    try {
      const res = await api.runAgent(runTarget.name, task)
      setResult(
        `${res.success ? '✅ 성공' : '❌ 실패'} · $${res.cost.toFixed(4)} · ${(res.duration_ms / 1000).toFixed(1)}s\n\n${res.content}`
      )
    } catch (e) {
      setResult(`오류: ${e}`)
    } finally {
      setRunning(false)
    }
  }

  const filtered = agents.filter((a) => filter === 'all' || a.domain === filter)

  if (loading) return <LoadingOverlay label="에이전트를 불러오는 중…" />

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 18 }}>
        <div className="page-title" style={{ marginBottom: 0 }}>에이전트 ({agents.length}종)</div>
        {/* 뷰 전환 */}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          {(['tree', 'grid'] as const).map((v) => (
            <button
              key={v}
              onClick={() => setView(v)}
              style={{
                padding: '6px 14px', fontSize: 12, fontWeight: 700, cursor: 'pointer', borderRadius: 8,
                border: `1px solid ${view === v ? 'transparent' : 'var(--border)'}`,
                background: view === v ? 'linear-gradient(135deg, var(--accent), var(--accent-p))' : 'var(--bg-card)',
                color: view === v ? '#fff' : 'var(--txt-muted)',
              }}
            >
              {v === 'tree' ? '🗂 팀 구조도' : '▦ 전체 목록'}
            </button>
          ))}
        </div>
      </div>

      {view === 'tree' && (
        <AgentTree
          router={router}
          byDomain={byDomain}
          openDomains={openDomains}
          onToggleDomain={(d) => setOpenDomains((cur) => { const n = new Set(cur); if (n.has(d)) n.delete(d); else n.add(d); return n })}
          onSelect={setSelected}
          runningAgents={runningAgents}
          disabled={disabled}
        />
      )}

      {view === 'grid' && (
      <>
      {/* Domain filter tabs */}
      <div className="domain-tabs">
        {(['all', 'general', 'dev', 'invest', 'wealth'] as DomainFilter[]).map((f) => (
          <button
            key={f}
            className={`domain-tab${filter === f ? ' active' : ''}`}
            onClick={() => setFilter(f)}
          >
            {f === 'all' ? 'ALL' : f === 'general' ? '일반' : f === 'dev' ? '코딩' : f === 'invest' ? '주식' : '자산관리'}
            {f !== 'all' && (
              <span style={{ marginLeft: 5, opacity: 0.7 }}>
                ({agents.filter((a) => a.domain === f).length})
              </span>
            )}
          </button>
        ))}
      </div>

      <div className="agents-grid">
        {filtered.map((a) => {
          const modelKey   = MODEL_SHORT[a.model] ?? 'sonnet'
          const isDisabled = disabled.includes(a.name)
          const isRunning  = runningAgents.has(a.name)

          return (
            <div
              key={a.name}
              className={[
                'agent-card',
                isDisabled ? 'disabled' : '',
                isRunning  ? 'running-active' : '',
              ].filter(Boolean).join(' ')}
            >
              {/* Card header: name + toggle */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div className="agent-name">{a.name}</div>
                <label className="agent-toggle" title={isDisabled ? '활성화' : '비활성화'}>
                  <input
                    type="checkbox"
                    checked={!isDisabled}
                    onChange={() => toggleDisabled(a.name)}
                  />
                  <span className="agent-toggle-track" />
                </label>
              </div>

              <div className="agent-desc">{a.description}</div>

              <div className="agent-meta">
                <span className={`badge ${a.domain}`}>{a.domain}</span>
                <span className={`badge ${modelKey}`}>{modelKey}</span>
                {a.critical && <span className="badge gate">GATE</span>}
                {isRunning  && <span className="badge running">RUNNING</span>}
                {isDisabled && <span className="badge disabled-badge">DISABLED</span>}
                <span style={{ fontSize: 10, color: 'var(--txt-muted)' }}>최대 {a.max_turns}턴</span>
              </div>

              <Button
                text="직접 실행"
                type="normal"
                stylingMode="outlined"
                icon="play"
                disabled={isDisabled}
                onClick={() => { setRunTarget(a); setTask(''); setResult(null) }}
              />
            </div>
          )
        })}
      </div>
      </>
      )}

      {/* 에이전트 상세 (계층도에서 클릭) */}
      <Popup
        visible={!!selected}
        onHiding={() => setSelected(null)}
        title={selected ? selected.name : ''}
        width={460}
        height={360}
        dragEnabled
        showCloseButton
        contentRender={() => {
          // DevExtreme Popup은 children 직접 전달 시 렌더되지 않음 → contentRender 사용
          if (!selected) return <div />
          return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 8 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <span className={`badge ${selected.domain}`}>{selected.domain}</span>
              <span className={`badge ${MODEL_SHORT[selected.model] ?? 'sonnet'}`}>{MODEL_SHORT[selected.model] ?? 'sonnet'}</span>
              <span className="badge" style={{ background: 'rgba(148,163,184,0.15)', color: 'var(--txt-muted)' }}>
                {selected.role === 'router' ? '라우터' : selected.role === 'orchestrator' ? '대표' : '워커'}
              </span>
              {selected.critical && <span className="badge gate">GATE</span>}
              {runningAgents.has(selected.name) && <span className="badge running">RUNNING</span>}
            </div>
            <div style={{ fontSize: 13, color: 'var(--txt)', lineHeight: 1.6 }}>{selected.description}</div>
            <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>
              모델 {MODEL_SHORT[selected.model] ?? 'sonnet'} · 최대 {selected.max_turns}턴
              {selected.tool_names.length > 0 && ` · 도구 ${selected.tool_names.join(', ')}`}
            </div>
            {selected.role !== 'router' && selected.role !== 'orchestrator' && (
              <Button
                text="직접 실행"
                type="default"
                stylingMode="contained"
                icon="play"
                disabled={disabled.includes(selected.name)}
                onClick={() => { setRunTarget(selected); setTask(''); setResult(null); setSelected(null) }}
              />
            )}
          </div>
          )
        }}
      />

      <Popup
        visible={!!runTarget}
        onHiding={() => { setRunTarget(null); setResult(null) }}
        title={runTarget ? `${runTarget.name} 직접 실행` : ''}
        width={560}
        height={480}
        dragEnabled
        showCloseButton
        contentRender={() => (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 8 }}>
            <TextArea
              value={task}
              onValueChange={setTask}
              height={100}
              placeholder="에이전트에게 전달할 작업 내용을 입력하세요"
              disabled={running}
            />
            <Button
              text={running ? '실행 중...' : '실행'}
              type="default"
              stylingMode="contained"
              icon="play"
              disabled={running || !task.trim()}
              onClick={handleRun}
            />
            {running && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <LoadIndicator height={24} width={24} />
                <span style={{ fontSize: 13, color: 'var(--txt-muted)' }}>에이전트 실행 중...</span>
              </div>
            )}
            {result && (
              <div className="summary-box" style={{ maxHeight: 260 }}>{result}</div>
            )}
          </div>
        )}
      />
    </div>
  )
}

// ── 팀 계층 구조도 ────────────────────────────────────────────────────────────
// mission_router(분류) → 4개 카테고리 대표(오케스트레이터) → 워커.
// 카테고리 카드를 클릭하면 소속 워커가 펼쳐진다. 워커 칩 클릭 → 상세 팝업.
interface TreeProps {
  router?: AgentInfo
  byDomain: Record<string, { orch?: AgentInfo; workers: AgentInfo[] }>
  openDomains: Set<string>
  onToggleDomain: (d: string) => void
  onSelect: (a: AgentInfo) => void
  runningAgents: Set<string>
  disabled: string[]
}

function AgentChip({ a, onSelect, running, off }: {
  a: AgentInfo; onSelect: (a: AgentInfo) => void; running: boolean; off: boolean
}) {
  return (
    <button
      onClick={() => onSelect(a)}
      title={a.description}
      className="tree-chip"
      style={{ opacity: off ? 0.4 : 1, borderColor: running ? 'var(--mc-running)' : 'var(--border)' }}
    >
      <span style={{ width: 7, height: 7, borderRadius: '50%', flexShrink: 0,
        background: running ? 'var(--mc-running)' : a.critical ? '#f87171' : 'var(--txt-muted)',
        boxShadow: running ? '0 0 6px var(--mc-running)' : 'none' }} />
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.name}</span>
    </button>
  )
}

function AgentTree({ router, byDomain, openDomains, onToggleDomain, onSelect, runningAgents, disabled }: TreeProps) {
  return (
    <div className="agent-tree">
      {/* 라우터 노드 */}
      {router && (
        <div className="tree-router" onClick={() => onSelect(router)} title={router.description}>
          <span style={{ fontSize: 16 }}>🔀</span>
          <div>
            <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--txt)' }}>{router.name}</div>
            <div style={{ fontSize: 11, color: 'var(--txt-muted)' }}>분류 전담 · 모든 미션의 진입점</div>
          </div>
          {runningAgents.has(router.name) && <span className="badge running" style={{ marginLeft: 'auto' }}>RUNNING</span>}
        </div>
      )}

      <div className="tree-connector">▼ 분류 후 위임</div>

      {/* 4개 카테고리 */}
      <div className="tree-domains">
        {DOMAIN_ORDER.map((d) => {
          const meta = DOMAIN_META[d]
          const slot = byDomain[d] ?? { workers: [] }
          const isOpen = openDomains.has(d)
          const total = (slot.orch ? 1 : 0) + slot.workers.length
          const activeCount = [slot.orch, ...slot.workers].filter((a) => a && runningAgents.has(a.name)).length
          return (
            <div key={d} className={`tree-domain${isOpen ? ' open' : ''}`} style={{ borderColor: isOpen ? meta.color : 'var(--border)' }}>
              <button className="tree-domain-head" onClick={() => onToggleDomain(d)}>
                <span style={{ fontSize: 18 }}>{meta.icon}</span>
                <span style={{ fontWeight: 800, fontSize: 14, color: 'var(--txt)' }}>{meta.label}</span>
                <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>{total}종</span>
                {activeCount > 0 && (
                  <span className="badge running" style={{ fontSize: 9 }}>● {activeCount}</span>
                )}
                <span style={{ marginLeft: 'auto', color: meta.color, fontSize: 12 }}>{isOpen ? '▲' : '▼'}</span>
              </button>
              {/* 대표(오케스트레이터)는 항상 표시 */}
              {slot.orch && (
                <div className="tree-orch" onClick={() => onSelect(slot.orch!)} title={slot.orch.description}
                  style={{ borderLeftColor: meta.color }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: meta.color }}>대표</span>
                  <span style={{ fontSize: 12, color: 'var(--txt)' }}>{slot.orch.name}</span>
                  {runningAgents.has(slot.orch.name) && <span className="badge running" style={{ marginLeft: 'auto', fontSize: 9 }}>RUN</span>}
                </div>
              )}
              {/* 워커는 펼쳤을 때만 */}
              {isOpen && (
                <div className="tree-workers">
                  {slot.workers.map((w) => (
                    <AgentChip key={w.name} a={w} onSelect={onSelect}
                      running={runningAgents.has(w.name)} off={disabled.includes(w.name)} />
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
      <div style={{ fontSize: 11, color: 'var(--txt-muted)', marginTop: 12, textAlign: 'center' }}>
        카테고리를 클릭하면 소속 워커가 펼쳐집니다 · 에이전트 칩을 클릭하면 상세가 열립니다
      </div>
    </div>
  )
}
