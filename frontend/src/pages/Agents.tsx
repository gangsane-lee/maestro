import Button from 'devextreme-react/button'
import LoadIndicator from 'devextreme-react/load-indicator'
import Popup from 'devextreme-react/popup'
import TextArea from 'devextreme-react/text-area'
import { useContext, useEffect, useState } from 'react'
import { ActiveMissionsContext } from '../App'
import { api, AgentInfo } from '../api/client'
import { STORAGE_KEYS, getJSON, setJSON } from '../lib/storage'

const MODEL_SHORT: Record<string, string> = {
  'claude-opus-4-7':          'opus',
  'claude-opus-4-7-20251001': 'opus',
  'claude-sonnet-4-6':        'sonnet',
  'claude-sonnet-4-6-20251001': 'sonnet',
  'claude-haiku-4-5-20251001':  'haiku',
}

function loadDisabled(): string[] {
  const arr = getJSON<string[]>(STORAGE_KEYS.disabledAgents, [])
  return Array.isArray(arr) ? arr : []
}

type DomainFilter = 'all' | 'general' | 'dev' | 'invest' | 'wealth'

export default function Agents() {
  const [agents,     setAgents]     = useState<AgentInfo[]>([])
  const [disabled,   setDisabled]   = useState<string[]>(() => loadDisabled())
  const [filter,     setFilter]     = useState<DomainFilter>('all')
  const [runTarget,  setRunTarget]  = useState<AgentInfo | null>(null)
  const [task,       setTask]       = useState('')
  const [result,     setResult]     = useState<string | null>(null)
  const [running,    setRunning]    = useState(false)

  const { runningAgents } = useContext(ActiveMissionsContext)

  useEffect(() => {
    api.listAgents().then(setAgents).catch(console.error)
  }, [])

  const toggleDisabled = (name: string) => {
    setDisabled((prev) => {
      const next = prev.includes(name)
        ? prev.filter((n) => n !== name)
        : [...prev, name]
      setJSON(STORAGE_KEYS.disabledAgents, next)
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

  return (
    <div>
      <div className="page-title">에이전트 ({agents.length}종)</div>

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

      <Popup
        visible={!!runTarget}
        onHiding={() => { setRunTarget(null); setResult(null) }}
        title={runTarget ? `${runTarget.name} 직접 실행` : ''}
        width={560}
        height={480}
        dragEnabled
        showCloseButton
      >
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
      </Popup>
    </div>
  )
}
