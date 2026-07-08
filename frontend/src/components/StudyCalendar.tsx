import { useMemo, useState, type CSSProperties } from 'react'
import type { StudyEntry } from '../api/client'

// 메모리북 캘린더 — 일정(agenda)/주/년 전환. 실적·금리·선거 등 주요 이슈를 가독성 있게.
type Mode = 'agenda' | 'week' | 'year'
const EK: Record<string, string> = { earnings: '실적', rate: '금리', election: '선거', product: '제품', macro: '매크로', other: '기타' }
const WD = ['일', '월', '화', '수', '목', '금', '토']
const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const parse = (s: string) => { const [y, m, dd] = (s || '').split('-').map(Number); return new Date(y || 1970, (m || 1) - 1, dd || 1) }
const kindColor = (k: string) => (k === 'earnings' ? '#60a5fa' : k === 'rate' ? '#fbbf24' : k === 'election' ? '#f472b6' : k === 'product' ? '#34d399' : k === 'macro' ? '#a78bfa' : 'var(--txt-muted)')

const TBTN = (active: boolean): CSSProperties => ({
  padding: '5px 14px', fontSize: 12, fontWeight: 700, cursor: 'pointer', borderRadius: 999,
  border: `1px solid ${active ? 'transparent' : 'var(--border)'}`,
  background: active ? 'linear-gradient(135deg, var(--accent), var(--accent-p))' : 'var(--bg-card)',
  color: active ? '#fff' : 'var(--txt-muted)',
})
const NAV: CSSProperties = { padding: '4px 10px', fontSize: 12, cursor: 'pointer', borderRadius: 7, background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)' }

function EventChip({ e, showDate }: { e: StudyEntry; showDate?: boolean }) {
  const tk = e.ticker_name || e.ticker
  return (
    <div title={e.summary} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '3px 6px', borderRadius: 5, background: 'var(--bg-surface)', fontSize: 11.5 }}>
      <span style={{ width: 7, height: 7, borderRadius: 4, background: kindColor(e.event_kind), flexShrink: 0 }} />
      {showDate && e.event_date && <span style={{ color: 'var(--txt-dim)', fontVariantNumeric: 'tabular-nums' }}>{e.event_date.slice(5)}</span>}
      <span style={{ color: 'var(--txt)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{tk ? `[${tk}] ` : ''}{e.title}</span>
      {e.event_kind && <span style={{ marginLeft: 'auto', color: kindColor(e.event_kind), fontSize: 10, fontWeight: 700 }}>{EK[e.event_kind] ?? e.event_kind}</span>}
    </div>
  )
}

export default function StudyCalendar({ events }: { events: StudyEntry[] }) {
  const [mode, setMode] = useState<Mode>('agenda')
  const [anchor, setAnchor] = useState(() => new Date())
  const todayStr = ymd(new Date())

  const byDate = useMemo(() => {
    const m = new Map<string, StudyEntry[]>()
    for (const e of events) if (e.event_date) m.set(e.event_date, [...(m.get(e.event_date) ?? []), e])
    return m
  }, [events])
  // 날짜 미정 이벤트(실적발표 등 분기만 언급되어 구체 날짜가 없는 경우) — 누락 방지용 버킷
  const undated = useMemo(() => events.filter((e) => !e.event_date), [events])

  const card: CSSProperties = { background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 16px' }
  const shift = (days: number) => setAnchor((a) => { const d = new Date(a); d.setDate(d.getDate() + days); return d })
  const shiftYear = (y: number) => setAnchor((a) => { const d = new Date(a); d.setFullYear(d.getFullYear() + y); return d })

  // ── 헤더 ──
  const header = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
      <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--txt)' }}>📅 캘린더</span>
      <div style={{ display: 'flex', gap: 6, marginLeft: 6 }}>
        <button style={TBTN(mode === 'agenda')} onClick={() => setMode('agenda')}>일정</button>
        <button style={TBTN(mode === 'week')} onClick={() => setMode('week')}>주별</button>
        <button style={TBTN(mode === 'year')} onClick={() => setMode('year')}>년별</button>
      </div>
      {mode !== 'agenda' && (
        <div style={{ display: 'flex', gap: 6, marginLeft: 'auto', alignItems: 'center' }}>
          <button style={NAV} onClick={() => (mode === 'week' ? shift(-7) : shiftYear(-1))}>‹</button>
          <button style={NAV} onClick={() => setAnchor(new Date())}>오늘</button>
          <button style={NAV} onClick={() => (mode === 'week' ? shift(7) : shiftYear(1))}>›</button>
        </div>
      )}
    </div>
  )

  if (events.length === 0) {
    return (
      <div style={card}>
        {header}
        <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>등록된 일정이 없습니다. 기입에 "6/19 마이크론 실적" 처럼 적으면 자동 분류됩니다.</div>
      </div>
    )
  }

  // ── 일정(agenda): 날짜 오름차순, 오늘 이후 우선 ──
  if (mode === 'agenda') {
    const dates = [...byDate.keys()].sort()
    const upcoming = dates.filter((d) => d >= todayStr)
    const past = dates.filter((d) => d < todayStr).reverse()
    const renderDay = (d: string) => {
      const dt = parse(d)
      const dday = Math.round((dt.getTime() - parse(todayStr).getTime()) / 86400000)
      return (
        <div key={d} style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
          <div style={{ minWidth: 92, flexShrink: 0, textAlign: 'right' }}>
            <div style={{ fontSize: 12.5, fontWeight: 700, color: d === todayStr ? 'var(--accent)' : 'var(--txt)' }}>{d.slice(5)} ({WD[dt.getDay()]})</div>
            <div style={{ fontSize: 10.5, color: dday >= 0 && dday <= 7 ? 'var(--accent)' : 'var(--txt-dim)' }}>{dday === 0 ? 'D-DAY' : dday > 0 ? `D-${dday}` : `D+${-dday}`}</div>
          </div>
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>{(byDate.get(d) ?? []).map((e) => <EventChip key={e.id} e={e} />)}</div>
        </div>
      )
    }
    return (
      <div style={card}>
        {header}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {upcoming.length > 0 && <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent)' }}>다가오는 일정</div>}
          {upcoming.map(renderDay)}
          {past.length > 0 && <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--txt-dim)', marginTop: 6 }}>지난 일정</div>}
          <div style={{ opacity: 0.7, display: 'flex', flexDirection: 'column', gap: 10 }}>{past.slice(0, 30).map(renderDay)}</div>
          {undated.length > 0 && (
            <>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--warn)', marginTop: 6 }}>📌 날짜 미정 (분기·추정 일정)</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>{undated.map((e) => <EventChip key={e.id} e={e} />)}</div>
            </>
          )}
        </div>
      </div>
    )
  }

  // ── 주별: 월~일 7일 ──
  if (mode === 'week') {
    const mon = new Date(anchor); mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7))
    const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(mon); d.setDate(d.getDate() + i); return d })
    const sun = days[6]
    return (
      <div style={card}>
        {header}
        <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginBottom: 10 }}>{ymd(mon)} ~ {ymd(sun)}</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
          {days.map((d) => {
            const k = ymd(d); const evs = byDate.get(k) ?? []; const isToday = k === todayStr
            return (
              <div key={k} style={{ border: `1px solid ${isToday ? 'var(--accent)' : 'var(--border)'}`, borderRadius: 8, padding: 8, minHeight: 80, background: 'var(--bg-surface)' }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: isToday ? 'var(--accent)' : d.getDay() === 0 ? '#ef4444' : 'var(--txt)', marginBottom: 6 }}>{d.getDate()}일 ({WD[d.getDay()]})</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>{evs.map((e) => <EventChip key={e.id} e={e} />)}</div>
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  // ── 년별: 12개월 ──
  const year = anchor.getFullYear()
  return (
    <div style={card}>
      {header}
      <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--txt)', marginBottom: 10 }}>{year}년</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10 }}>
        {Array.from({ length: 12 }, (_, m) => {
          const prefix = `${year}-${pad(m + 1)}`
          const evs = [...byDate.entries()].filter(([d]) => d.startsWith(prefix)).flatMap(([, list]) => list)
          return (
            <div key={m} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, background: 'var(--bg-surface)', opacity: evs.length ? 1 : 0.55 }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--txt)', marginBottom: 6 }}>{m + 1}월 <span style={{ fontSize: 10.5, color: 'var(--txt-dim)', fontWeight: 400 }}>· {evs.length}건</span></div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>{evs.map((e) => <EventChip key={e.id} e={e} showDate />)}</div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
