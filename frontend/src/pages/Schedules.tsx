import { useCallback, useEffect, useState } from 'react'
import { api, type Schedule } from '../api/client'

// 예약 미션 (v5) — 정기 스케줄 CRUD. 실행은 백엔드 스케줄러(30초 폴링)가 담당.

const DOW_LABELS = ['월', '화', '수', '목', '금', '토', '일']

function scheduleLabel(s: Schedule): string {
  const v = s.schedule_value
  if (s.schedule_type === 'daily') return `매일 ${v.time ?? '09:00'}`
  if (s.schedule_type === 'weekly') return `매주 ${DOW_LABELS[v.dow ?? 0]} ${v.time ?? '09:00'}`
  return `${v.minutes ?? 60}분마다`
}

function formatTs(ts: number | null): string {
  if (!ts) return '—'
  return new Date(ts * 1000).toLocaleString('ko-KR', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  })
}

const inputStyle: React.CSSProperties = {
  background: 'var(--bg-surface)', color: 'var(--txt)',
  border: '1px solid var(--border)', borderRadius: 6,
  padding: '7px 10px', fontSize: 13, width: '100%',
}

export default function Schedules() {
  const [items, setItems] = useState<Schedule[]>([])
  const [error, setError] = useState<string | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [busy, setBusy] = useState(false)

  // 생성 폼 상태
  const [name, setName] = useState('')
  const [mission, setMission] = useState('')
  const [stype, setStype] = useState<'daily' | 'weekly' | 'interval'>('daily')
  const [time, setTime] = useState('08:00')
  const [dow, setDow] = useState(0)
  const [minutes, setMinutes] = useState(60)
  const [notify, setNotify] = useState(true)

  const refresh = useCallback(() => {
    api.listSchedules().then(setItems).catch((e) => setError(String(e)))
  }, [])

  useEffect(() => {
    refresh()
    const id = setInterval(refresh, 30_000)
    return () => clearInterval(id)
  }, [refresh])

  const handleCreate = async () => {
    if (!name.trim() || !mission.trim()) return
    setBusy(true)
    try {
      const schedule_value =
        stype === 'daily' ? { time }
        : stype === 'weekly' ? { dow, time }
        : { minutes }
      await api.createSchedule({
        name: name.trim(), mission: mission.trim(),
        schedule_type: stype, schedule_value, notify_telegram: notify,
      })
      setName(''); setMission(''); setShowForm(false)
      refresh()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  const toggle = (s: Schedule) =>
    api.updateSchedule(s.id, { enabled: !s.enabled }).then(refresh).catch((e) => setError(String(e)))

  const remove = (s: Schedule) => {
    if (!window.confirm(`예약 미션 "${s.name}"을(를) 삭제할까요?`)) return
    api.deleteSchedule(s.id).then(refresh).catch((e) => setError(String(e)))
  }

  const runNow = (s: Schedule) =>
    api.runScheduleNow(s.id).then(refresh).catch((e) => setError(String(e)))

  return (
    <div>
      <div className="page-title">예약 미션</div>

      {error && (
        <div style={{ color: '#f87171', fontSize: 13, marginBottom: 16, padding: '10px 14px', background: 'rgba(239,68,68,0.08)', borderRadius: 8, border: '1px solid rgba(239,68,68,0.2)' }}>
          {error}
          <button onClick={() => setError(null)} style={{ marginLeft: 10, background: 'none', border: 'none', color: '#f87171', cursor: 'pointer' }}>✕</button>
        </div>
      )}

      <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginBottom: 16, lineHeight: 1.6 }}>
        정해진 주기에 MAESTRO 에이전트가 미션을 자동 실행합니다.
        텔레그램 알림을 켜면 완료 시 결과 요약이 전송됩니다. (예: 매일 아침 시장 브리핑)
      </div>

      {/* 생성 토글 */}
      <button
        onClick={() => setShowForm((v) => !v)}
        style={{
          marginBottom: 16, padding: '8px 16px', fontSize: 13, fontWeight: 600, cursor: 'pointer',
          background: showForm ? 'var(--bg-card)' : 'rgba(59,130,246,0.12)',
          color: showForm ? 'var(--txt-muted)' : '#60a5fa',
          border: '1px solid rgba(59,130,246,0.3)', borderRadius: 8,
        }}
      >
        {showForm ? '✕ 닫기' : '＋ 새 예약 미션'}
      </button>

      {/* 생성 폼 */}
      {showForm && (
        <div className="section-card">
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 12 }}>
            <div>
              <div style={{ fontSize: 11, color: 'var(--txt-muted)', marginBottom: 5 }}>이름</div>
              <input style={inputStyle} value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 아침 시장 브리핑" />
            </div>
            <div>
              <div style={{ fontSize: 11, color: 'var(--txt-muted)', marginBottom: 5 }}>주기</div>
              <div style={{ display: 'flex', gap: 8 }}>
                <select style={{ ...inputStyle, width: 110 }} value={stype} onChange={(e) => setStype(e.target.value as typeof stype)}>
                  <option value="daily">매일</option>
                  <option value="weekly">매주</option>
                  <option value="interval">간격</option>
                </select>
                {stype === 'weekly' && (
                  <select style={{ ...inputStyle, width: 70 }} value={dow} onChange={(e) => setDow(Number(e.target.value))}>
                    {DOW_LABELS.map((d, i) => <option key={d} value={i}>{d}</option>)}
                  </select>
                )}
                {stype !== 'interval' ? (
                  <input style={{ ...inputStyle, width: 150 }} type="time" value={time} onChange={(e) => setTime(e.target.value)} />
                ) : (
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input style={{ ...inputStyle, width: 80 }} type="number" min={5} value={minutes} onChange={(e) => setMinutes(Math.max(5, Number(e.target.value)))} />
                    <span style={{ fontSize: 12, color: 'var(--txt-muted)' }}>분마다</span>
                  </span>
                )}
              </div>
            </div>
          </div>
          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 11, color: 'var(--txt-muted)', marginBottom: 5 }}>미션 내용</div>
            <textarea
              style={{ ...inputStyle, minHeight: 70, resize: 'vertical', fontFamily: 'inherit' }}
              value={mission}
              onChange={(e) => setMission(e.target.value)}
              placeholder="예: 코스피·나스닥 주요 지수와 보유 관심 종목 시황을 정리해서 브리핑해줘"
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--txt-muted)', cursor: 'pointer' }}>
              <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
              완료 시 텔레그램 알림
            </label>
            <button
              onClick={handleCreate}
              disabled={busy || !name.trim() || !mission.trim()}
              style={{
                marginLeft: 'auto', padding: '8px 20px', fontSize: 13, fontWeight: 700,
                cursor: busy ? 'wait' : 'pointer', background: 'var(--accent)', color: '#fff',
                border: 'none', borderRadius: 8, opacity: !name.trim() || !mission.trim() ? 0.5 : 1,
              }}
            >
              {busy ? '저장 중…' : '예약 등록'}
            </button>
          </div>
        </div>
      )}

      {/* 목록 */}
      {items.length === 0 ? (
        <div className="section-card" style={{ color: 'var(--txt-muted)', fontSize: 13 }}>
          등록된 예약 미션이 없습니다.
        </div>
      ) : (
        items.map((s) => (
          <div key={s.id} className="section-card" style={{ opacity: s.enabled ? 1 : 0.55 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--txt)' }}>⏰ {s.name}</span>
              <span style={{ fontSize: 12, color: '#60a5fa', fontWeight: 600 }}>{scheduleLabel(s)}</span>
              {s.notify_telegram && <span style={{ fontSize: 11, color: '#38bdf8' }}>✈️ 알림</span>}
              {!s.enabled && <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>(일시정지)</span>}
              <span style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
                <button onClick={() => runNow(s)} title="지금 즉시 1회 실행"
                  style={{ padding: '4px 10px', fontSize: 12, cursor: 'pointer', background: 'rgba(16,185,129,0.12)', color: '#34d399', border: '1px solid rgba(16,185,129,0.3)', borderRadius: 6 }}>
                  ▶ 지금 실행
                </button>
                <button onClick={() => toggle(s)}
                  style={{ padding: '4px 10px', fontSize: 12, cursor: 'pointer', background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)', borderRadius: 6 }}>
                  {s.enabled ? '⏸ 일시정지' : '▶ 재개'}
                </button>
                <button onClick={() => remove(s)}
                  style={{ padding: '4px 10px', fontSize: 12, cursor: 'pointer', background: 'rgba(239,68,68,0.08)', color: '#f87171', border: '1px solid rgba(239,68,68,0.25)', borderRadius: 6 }}>
                  삭제
                </button>
              </span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--txt-muted)', margin: '10px 0', whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>
              {s.mission.length > 200 ? s.mission.slice(0, 200) + '…' : s.mission}
            </div>
            <div style={{ display: 'flex', gap: 18, fontSize: 12, color: 'var(--txt-muted)' }}>
              <span>다음 실행: {s.enabled ? formatTs(s.next_run_at) : '—'}</span>
              <span>마지막 실행: {formatTs(s.last_run_at)}</span>
            </div>
          </div>
        ))
      )}
    </div>
  )
}
