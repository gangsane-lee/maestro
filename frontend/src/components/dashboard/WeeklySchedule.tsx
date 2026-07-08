import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, type StudyEntry } from '../../api/client'
import EventPopup, { EVENT_KIND_LABEL, eventKindColor } from '../EventPopup'

// 대시보드 상단 주간 일정 — 오늘부터 7일간 메모리북 일정(event)을 요일별로 표시.
// 데이터는 메모리북(StudyBook)의 event 항목(event_date)을 재사용한다.
// 일정 클릭 → 상세 팝업, 팝업의 '경제 캘린더 열기' 또는 헤더 '열기 →' → /calendar 탭.

const DOW = ['일', '월', '화', '수', '목', '금', '토']

function fmtLocal(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export default function WeeklySchedule() {
  const [events, setEvents] = useState<StudyEntry[]>([])
  const [selected, setSelected] = useState<StudyEntry | null>(null)
  const navigate = useNavigate()

  useEffect(() => {
    let alive = true
    const today = new Date()
    const to = new Date(); to.setDate(today.getDate() + 6)
    api.getStudyCalendar(fmtLocal(today), fmtLocal(to))
      .then((r) => { if (alive) setEvents(r.items.filter((e) => e.event_date)) })
      .catch(() => { /* 위젯은 실패 시 숨김 */ })
    return () => { alive = false }
  }, [])

  // 오늘~+6일 각 날짜별 일정 그룹 (윈도우 밖 일정은 제외, 중요도 높은 순)
  const { days, count } = useMemo(() => {
    const base = new Date()
    const fromStr = fmtLocal(base)
    const toDate = new Date(); toDate.setDate(base.getDate() + 6)
    const toStr = fmtLocal(toDate)
    const inWin = events.filter((e) => e.event_date >= fromStr && e.event_date <= toStr)
    const map = new Map<string, StudyEntry[]>()
    for (const e of inWin) map.set(e.event_date, [...(map.get(e.event_date) ?? []), e])
    for (const list of map.values()) list.sort((a, b) => b.importance - a.importance)
    const out: { date: string; dom: number; dow: string; isToday: boolean; isWeekend: boolean; items: StudyEntry[] }[] = []
    for (let i = 0; i < 7; i++) {
      const d = new Date(base); d.setDate(base.getDate() + i)
      const ds = fmtLocal(d)
      out.push({
        date: ds, dom: d.getDate(), dow: DOW[d.getDay()],
        isToday: i === 0, isWeekend: d.getDay() === 0 || d.getDay() === 6,
        items: map.get(ds) ?? [],
      })
    }
    return { days: out, count: inWin.length }
  }, [events])

  const openCalendar = (e?: StudyEntry) => {
    setSelected(null)
    navigate('/calendar', e ? { state: { date: e.event_date, entryId: e.id } } : undefined)
  }

  return (
    <div className="section-card">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
        <h3 style={{ margin: 0 }}>📅 주간 일정 <span style={{ fontSize: 12, fontWeight: 400, color: 'var(--txt-muted)' }}>· 향후 7일 {count}건</span></h3>
        <button onClick={() => openCalendar()}
          style={{ padding: '4px 12px', fontSize: 12, cursor: 'pointer', borderRadius: 7, background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)' }}>
          경제 캘린더 →
        </button>
      </div>
      {count === 0 && (
        <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginBottom: 10 }}>
          이번 주 등록된 일정이 없습니다 · 메모리북에서 <b>event(일정)</b>를 추가하면 여기에 표시됩니다.
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 8 }}>
        {days.map((d) => (
          <div key={d.date}
            style={{
              minHeight: 96, padding: '8px 8px 10px', borderRadius: 10,
              border: `1px solid ${d.isToday ? 'var(--accent)' : 'var(--border)'}`,
              background: d.isToday ? 'color-mix(in srgb, var(--accent) 8%, var(--bg-card))' : 'var(--bg-card)',
              display: 'flex', flexDirection: 'column', gap: 6,
            }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 4 }}>
              <span style={{ fontSize: 14, fontWeight: 800, color: d.isToday ? 'var(--accent)' : 'var(--txt)' }}>{d.dom}</span>
              <span style={{ fontSize: 10.5, fontWeight: 700, color: d.isToday ? 'var(--accent)' : d.isWeekend ? 'var(--error)' : 'var(--txt-muted)' }}>{d.dow}</span>
              {d.isToday && <span style={{ marginLeft: 'auto', fontSize: 9, fontWeight: 800, color: 'var(--accent)' }}>TODAY</span>}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, overflow: 'hidden' }}>
              {d.items.length === 0 ? (
                <span style={{ fontSize: 10.5, color: 'var(--txt-dim)' }}>—</span>
              ) : (
                d.items.slice(0, 3).map((e) => (
                  <button key={e.id} onClick={() => setSelected(e)}
                    title={`${e.title}${e.ticker_name ? ` · ${e.ticker_name}` : ''} — 클릭해 상세 보기`}
                    style={{
                      fontSize: 10.5, lineHeight: 1.3, padding: '3px 6px', borderRadius: 6,
                      border: 'none', cursor: 'pointer', textAlign: 'left', minWidth: 0,
                      background: `color-mix(in srgb, ${eventKindColor(e.event_kind)} 14%, transparent)`,
                      color: eventKindColor(e.event_kind),
                      whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                      fontWeight: e.importance >= 4 ? 800 : 600,
                    }}>
                    {e.importance >= 4 ? '★ ' : ''}
                    {e.event_kind && EVENT_KIND_LABEL[e.event_kind] ? `[${EVENT_KIND_LABEL[e.event_kind]}] ` : ''}{e.title}
                  </button>
                ))
              )}
              {d.items.length > 3 && (
                <span style={{ fontSize: 10, color: 'var(--txt-dim)' }}>+{d.items.length - 3}건 더</span>
              )}
            </div>
          </div>
        ))}
      </div>
      {selected && (
        <EventPopup entry={selected} onClose={() => setSelected(null)}
          onOpenCalendar={() => openCalendar(selected)} />
      )}
    </div>
  )
}
