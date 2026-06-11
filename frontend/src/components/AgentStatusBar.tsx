import { useContext, useMemo } from 'react'
import { ActiveMissionsContext } from '../App'

function PulsingDot() {
  return (
    <span style={{
      display: 'inline-block',
      width: 6, height: 6, borderRadius: '50%',
      background: 'var(--mc-running)',
      boxShadow: '0 0 5px var(--mc-running)',
      animation: 'agentBarPulse 1.4s ease-in-out infinite',
      flexShrink: 0,
    }} />
  )
}

export default function AgentStatusBar() {
  const { runningByTab } = useContext(ActiveMissionsContext)

  const totalRunning = useMemo(
    () => [...runningByTab.values()].reduce((sum, v) => sum + v.agents.length, 0),
    [runningByTab],
  )

  const entries = useMemo(() => [...runningByTab.entries()], [runningByTab])

  return (
    <div className="agent-status-bar">
      {totalRunning === 0 ? (
        <span className="agent-status-bar-idle">모든 에이전트 대기 중</span>
      ) : (
        entries.map(([tabId, { label, agents }], groupIdx) => (
          <div key={tabId} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {groupIdx > 0 && <span className="tab-agent-sep">│</span>}
            <div className="tab-agent-group">
              <span className="tab-agent-label">{label}:</span>
              {agents.map((agent) => (
                <div key={`${tabId}-${agent}`} className="agent-chip-running">
                  <PulsingDot />
                  <span>{agent}</span>
                </div>
              ))}
            </div>
          </div>
        ))
      )}
      <style>{`
        @keyframes agentBarPulse {
          0%, 100% { opacity: 1; }
          50%       { opacity: 0.35; }
        }
      `}</style>
    </div>
  )
}
