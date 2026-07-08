import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { api, type StudyEntry } from '../api/client'
import EarningsCalendar from '../components/EarningsCalendar'
import EventPopup, { EVENT_KIND_LABEL, eventKindColor } from '../components/EventPopup'
import LoadingOverlay from '../components/LoadingOverlay'
import { useEsc } from '../lib/useEsc'

// 경제 캘린더 — 메모리북(스터디북)에 저장된 일정(kind=event)을 월간 달력 + 다가오는 일정으로 표시.
// 대시보드 주간 일정에서 '열기'로 진입하면 location.state.date의 달로 포커스하고,
// entryId가 있으면 해당 일정의 상세 팝업을 바로 연다.
// 상호작용 2단: 날짜 셀 클릭 → 그날 일정 리스트 팝업 → 항목 클릭 → 일정 세부 팝업(스택).

const WD = ['일', '월', '화', '수', '목', '금', '토']
const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`

function fmtDay(ds: string): string {
  const [y, m, d] = ds.split('-').map(Number)
  if (!y || !m || !d) return ds
  return `${y}년 ${m}월 ${d}일 (${WD[new Date(y, m - 1, d).getDay()]})`
}

const impColor = (n: number) => (n >= 5 ? '#ef4444' : n >= 4 ? '#fb923c' : n >= 3 ? '#fbbf24' : 'var(--txt-muted)')

// 하루 일정 리스트 팝업 — EventPopup(z 1300)보다 아래(z 1290)에 깔려 세부 창이 위로 스택된다.
// escActive: 세부 창이 열려 있는 동안 ESC가 이 팝업까지 한 번에 닫지 않도록 부모가 제어.
function DayListPopup({ date, events, escActive, onClose, onPick }: {
  date: string
  events: StudyEntry[]
  escActive: boolean
  onClose: () => void
  onPick: (e: StudyEntry) => void
}) {
  useEsc(escActive, onClose)
  return (
    <div onMouseDown={onClose} style={{ position: 'fixed', inset: 0, zIndex: 1290, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div onMouseDown={(e) => e.stopPropagation()} style={{
        width: 'min(560px, 94vw)', maxHeight: '80vh', display: 'flex', flexDirection: 'column', overflow: 'hidden',
        background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 14, boxShadow: '0 24px 60px rgba(0,0,0,0.45)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '14px 18px', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
          <span style={{ fontSize: 15, fontWeight: 800, color: 'var(--txt)' }}>📅 {fmtDay(date)}</span>
          <span style={{ fontSize: 12, fontWeight: 700, padding: '2px 10px', borderRadius: 999, background: 'color-mix(in srgb, var(--accent) 14%, transparent)', color: 'var(--accent-p)' }}>
            {events.length}건
          </span>
          <button onClick={onClose} aria-label="닫기" style={{ marginLeft: 'auto', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--txt-muted)', fontSize: 18, flexShrink: 0 }}>✕</button>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          {events.map((e) => {
            const kc = eventKindColor(e.event_kind)
            return (
              <button key={e.id} onClick={() => onPick(e)}
                style={{
                  display: 'flex', flexDirection: 'column', gap: 6, padding: '10px 13px', borderRadius: 10,
                  background: 'var(--bg-card)', border: '1px solid var(--border)', cursor: 'pointer', textAlign: 'left', minWidth: 0,
                }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <span style={{ fontSize: 10.5, fontWeight: 800, padding: '2px 9px', borderRadius: 999, flexShrink: 0,
                    background: `color-mix(in srgb, ${kc} 16%, transparent)`, color: kc }}>
                    {EVENT_KIND_LABEL[e.event_kind] ?? '일정'}
                  </span>
                  <span style={{ flex: 1, minWidth: 0, fontSize: 13.5, fontWeight: 700, color: 'var(--txt)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {e.title}
                  </span>
                  <span style={{ fontSize: 11, fontWeight: 700, color: impColor(e.importance), flexShrink: 0 }} title={`중요도 ${e.importance}/5`}>
                    {'★'.repeat(Math.max(1, Math.min(5, e.importance)))}
                  </span>
                </span>
                {(e.ticker_name || e.summary) && (
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, paddingLeft: 2 }}>
                    {e.ticker_name && (
                      <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--txt-muted)', background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 6, padding: '1.5px 8px', flexShrink: 0 }}>
                        {e.ticker_name}
                      </span>
                    )}
                    {e.summary && (
                      <span style={{ flex: 1, minWidth: 0, fontSize: 11.5, color: 'var(--txt-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {e.summary}
                      </span>
                    )}
                  </span>
                )}
              </button>
            )
          })}
        </div>

        <div style={{ padding: '10px 18px', borderTop: '1px solid var(--border)', fontSize: 10.5, color: 'var(--txt-dim)', flexShrink: 0 }}>
          항목을 클릭하면 세부 내용이 열립니다 · ESC로 닫기
        </div>
      </div>
    </div>
  )
}

interface NavState { date?: string; entryId?: number }

function parseYmd(s: string): { y: number; m: number; d: number } | null {
  const [y, m, d] = (s || '').split('-').map(Number)
  return y && m && d ? { y, m: m - 1, d } : null
}

const chipBtn = (active: boolean, color?: string): CSSProperties => ({
  padding: '4px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer', borderRadius: 999,
  border: `1px solid ${active ? (color ?? 'var(--accent)') : 'var(--border)'}`,
  background: active ? `color-mix(in srgb, ${color ?? 'var(--accent)'} 16%, transparent)` : 'var(--bg-card)',
  color: active ? (color ?? 'var(--accent-p)') : 'var(--txt-muted)',
})
const navBtn: CSSProperties = {
  background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--txt)',
  borderRadius: 8, padding: '5px 12px', cursor: 'pointer', fontSize: 13, fontWeight: 700,
}

export default function EconCalendar() {
  const location = useLocation()
  const navigate = useNavigate()
  const navState = (location.state ?? {}) as NavState
  const focusDate = useMemo(() => parseYmd(navState.date ?? ''), [navState.date])

  const today = new Date()
  const todayStr = ymd(today.getFullYear(), today.getMonth(), today.getDate())
  const [view, setView] = useState(() => focusDate
    ? { y: focusDate.y, m: focusDate.m }
    : { y: today.getFullYear(), m: today.getMonth() })
  const [events, setEvents] = useState<StudyEntry[] | null>(null)  // null = 로딩 전 (데이터 미표시)
  const [failed, setFailed] = useState(false)
  const [kindFilter, setKindFilter] = useState<string>('')          // '' = 전체
  const [selected, setSelected] = useState<StudyEntry | null>(null)
  const [selectedDay, setSelectedDay] = useState<string | null>(null) // 날짜 셀 클릭 → 그날 리스트 팝업
  const [openedFromNav, setOpenedFromNav] = useState(false)

  // 전체 일정 1회 로드 (개인 메모 기반이라 소량) + 60초 갱신
  useEffect(() => {
    let alive = true
    const load = () => {
      api.getStudyCalendar('', '')
        .then((r) => { if (alive) { setEvents(r.items); setFailed(false) } })
        .catch(() => { if (alive) setFailed(true) })
    }
    load()
    const id = window.setInterval(() => { if (!document.hidden) load() }, 60_000)
    return () => { alive = false; clearInterval(id) }
  }, [])

  // 대시보드에서 entryId로 진입 시 해당 일정 팝업 자동 오픈 (1회)
  useEffect(() => {
    if (openedFromNav || !navState.entryId || !events) return
    const e = events.find((x) => x.id === navState.entryId)
    if (e) setSelected(e)
    setOpenedFromNav(true)
  }, [events, navState.entryId, openedFromNav])

  const filtered = useMemo(
    () => (events ?? []).filter((e) => !kindFilter || e.event_kind === kindFilter),
    [events, kindFilter])

  const byDate = useMemo(() => {
    const m = new Map<string, StudyEntry[]>()
    for (const e of filtered) if (e.event_date) m.set(e.event_date, [...(m.get(e.event_date) ?? []), e])
    for (const list of m.values()) list.sort((a, b) => b.importance - a.importance)
    return m
  }, [filtered])

  const undated = useMemo(() => filtered.filter((e) => !e.event_date), [filtered])

  // 다가오는 일정 (오늘부터, 날짜 오름차순)
  const upcoming = useMemo(
    () => filtered
      .filter((e) => e.event_date && e.event_date >= todayStr)
      .sort((a, b) => a.event_date.localeCompare(b.event_date) || b.importance - a.importance)
      .slice(0, 30),
    [filtered, todayStr])

  // 월간 그리드 셀 (앞뒤 빈칸 포함)
  const cells = useMemo(() => {
    const first = new Date(view.y, view.m, 1)
    const startDow = first.getDay()
    const daysInMonth = new Date(view.y, view.m + 1, 0).getDate()
    const out: (string | null)[] = []
    for (let i = 0; i < startDow; i++) out.push(null)
    for (let d = 1; d <= daysInMonth; d++) out.push(ymd(view.y, view.m, d))
    while (out.length % 7 !== 0) out.push(null)
    return out
  }, [view])

  const shiftMonth = (delta: number) => setView((v) => {
    const m = v.m + delta
    if (m < 0) return { y: v.y - 1, m: 11 }
    if (m > 11) return { y: v.y + 1, m: 0 }
    return { y: v.y, m }
  })

  const monthCount = useMemo(() => {
    const prefix = `${view.y}-${pad(view.m + 1)}`
    return filtered.filter((e) => e.event_date.startsWith(prefix)).length
  }, [filtered, view])

  const kinds = Object.keys(EVENT_KIND_LABEL)

  if (events === null) {
    return failed
      ? (
        <div>
          <div className="page-title">경제 캘린더</div>
          <div className="section-card" style={{ color: 'var(--error)', fontSize: 13 }}>
            일정을 불러오지 못했습니다 — 백엔드 연결을 확인하세요. (자동 재시도 중)
          </div>
        </div>
      )
      : <LoadingOverlay label="경제 캘린더를 불러오는 중…" />
  }

  return (
    <div>
      <div className="page-title">경제 캘린더</div>

      {/* 툴바 — 월 이동 + 종류 필터 */}
      <div className="section-card" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <button style={navBtn} onClick={() => shiftMonth(-1)} aria-label="이전 달">‹</button>
        <span style={{ fontSize: 17, fontWeight: 800, color: 'var(--txt)', minWidth: 130, textAlign: 'center' }}>
          {view.y}년 {view.m + 1}월
        </span>
        <button style={navBtn} onClick={() => shiftMonth(1)} aria-label="다음 달">›</button>
        <button style={navBtn} onClick={() => setView({ y: today.getFullYear(), m: today.getMonth() })}>오늘</button>
        <span style={{ fontSize: 12, color: 'var(--txt-muted)' }}>이번 달 {monthCount}건 · 전체 {filtered.length}건</span>
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button style={chipBtn(kindFilter === '')} onClick={() => setKindFilter('')}>전체</button>
          {kinds.map((k) => (
            <button key={k} style={chipBtn(kindFilter === k, eventKindColor(k))} onClick={() => setKindFilter(kindFilter === k ? '' : k)}>
              {EVENT_KIND_LABEL[k]}
            </button>
          ))}
        </span>
      </div>

      <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        {/* 월간 달력 */}
        <div className="section-card" style={{ flex: '2 1 560px', minWidth: 0 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 6 }}>
            {WD.map((w, i) => (
              <div key={w} style={{ textAlign: 'center', fontSize: 11.5, fontWeight: 700, padding: '4px 0',
                color: i === 0 ? '#ef4444' : i === 6 ? '#3b82f6' : 'var(--txt-muted)' }}>{w}</div>
            ))}
            {cells.map((ds, i) => {
              if (ds === null) return <div key={`e${i}`} style={{ minHeight: 100 }} />
              const dayNum = Number(ds.slice(8))
              const isToday = ds === todayStr
              const isFocus = focusDate != null && ds === (navState.date ?? '')
              const dow = i % 7
              const evs = byDate.get(ds) ?? []
              const clickable = evs.length > 0
              return (
                // 날짜 셀 전체가 버튼 — 클릭하면 그날 일정 리스트 팝업이 먼저 뜬다
                <button key={ds} onClick={() => clickable && setSelectedDay(ds)}
                  title={clickable ? `${dayNum}일 일정 ${evs.length}건 보기` : undefined}
                  style={{
                    minHeight: 100, padding: '7px 7px 8px', borderRadius: 10,
                    border: `1px solid ${isToday ? 'var(--accent)' : isFocus ? 'var(--accent-p)' : 'var(--border)'}`,
                    background: isToday ? 'color-mix(in srgb, var(--accent) 8%, var(--bg-card))' : 'var(--bg-card)',
                    display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0, textAlign: 'left',
                    cursor: clickable ? 'pointer' : 'default',
                  }}>
                  {/* 날짜 줄 — 고정 높이로 아이콘·배지 기준선 통일 */}
                  <span style={{ display: 'flex', alignItems: 'center', gap: 4, height: 17, flexShrink: 0 }}>
                    <span style={{ fontSize: 12.5, fontWeight: 800, fontVariantNumeric: 'tabular-nums', lineHeight: 1,
                      color: isToday ? 'var(--accent)' : dow === 0 ? '#ef4444' : dow === 6 ? '#3b82f6' : 'var(--txt)' }}>{dayNum}</span>
                    {isToday && <span style={{ marginLeft: 'auto', fontSize: 8.5, fontWeight: 800, letterSpacing: '0.4px', color: 'var(--accent)', lineHeight: 1 }}>TODAY</span>}
                    {!isToday && clickable && (
                      <span style={{ marginLeft: 'auto', fontSize: 9, fontWeight: 800, lineHeight: 1, minWidth: 15, height: 15,
                        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: 999, padding: '0 4px',
                        background: 'color-mix(in srgb, var(--accent) 13%, transparent)', color: 'var(--accent-p)' }}>
                        {evs.length}
                      </span>
                    )}
                  </span>
                  <span style={{ display: 'flex', flexDirection: 'column', gap: 3, overflow: 'hidden', minWidth: 0 }}>
                    {evs.slice(0, 3).map((e) => (
                      <span key={e.id}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 5, padding: '2.5px 7px', borderRadius: 6, minWidth: 0,
                          background: `color-mix(in srgb, ${eventKindColor(e.event_kind)} 14%, transparent)`,
                          color: eventKindColor(e.event_kind), fontSize: 10.5, fontWeight: e.importance >= 4 ? 800 : 600,
                          lineHeight: 1.5,
                        }}>
                        <span style={{ width: 5, height: 5, borderRadius: 3, background: eventKindColor(e.event_kind), flexShrink: 0 }} />
                        <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>
                          {e.importance >= 4 ? '★ ' : ''}{e.title}
                        </span>
                      </span>
                    ))}
                    {evs.length > 3 && <span style={{ fontSize: 9.5, color: 'var(--txt-dim)', paddingLeft: 7 }}>+{evs.length - 3}건 더</span>}
                  </span>
                </button>
              )
            })}
          </div>
        </div>

        {/* 다가오는 일정 (agenda) */}
        <div className="section-card" style={{ flex: '1 1 300px', minWidth: 280 }}>
          <h3 style={{ margin: '0 0 12px' }}>⏳ 다가오는 일정 <span style={{ fontSize: 12, fontWeight: 400, color: 'var(--txt-muted)' }}>· {upcoming.length}건</span></h3>
          {upcoming.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>
              예정된 일정이 없습니다 — 메모리북(또는 텔레그램 메모리북 봇)에 "7/30 FOMC" 처럼 적으면 자동 등록됩니다.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {upcoming.map((e) => {
                const dd = e.d_day
                return (
                  <button key={e.id} onClick={() => setSelected(e)}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', borderRadius: 9,
                      background: 'var(--bg-card)', border: '1px solid var(--border)', cursor: 'pointer', textAlign: 'left', minWidth: 0,
                    }}>
                    <span style={{ fontSize: 10.5, fontWeight: 800, minWidth: 44, textAlign: 'center', padding: '2px 0', borderRadius: 999,
                      background: dd != null && dd >= 0 && dd <= 7 ? 'color-mix(in srgb, var(--accent) 16%, transparent)' : 'var(--bg-surface)',
                      color: dd != null && dd >= 0 && dd <= 7 ? 'var(--accent-p)' : 'var(--txt-muted)' }}>
                      {dd === 0 ? 'D-DAY' : dd != null && dd > 0 ? `D-${dd}` : e.event_date.slice(5)}
                    </span>
                    <span style={{ width: 6, height: 6, borderRadius: 3, background: eventKindColor(e.event_kind), flexShrink: 0 }} />
                    <span style={{ flex: 1, minWidth: 0, fontSize: 12, fontWeight: 600, color: 'var(--txt)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {e.ticker_name ? `[${e.ticker_name}] ` : ''}{e.title}
                    </span>
                    <span style={{ fontSize: 10, color: 'var(--txt-dim)', fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>{e.event_date.slice(5)}</span>
                  </button>
                )
              })}
            </div>
          )}

          {undated.length > 0 && (
            <>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--warn)', margin: '14px 0 6px' }}>📌 날짜 미정 (분기·추정)</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {undated.map((e) => (
                  <button key={e.id} onClick={() => setSelected(e)}
                    style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '6px 10px', borderRadius: 8, background: 'var(--bg-card)', border: '1px solid var(--border)', cursor: 'pointer', textAlign: 'left', minWidth: 0 }}>
                    <span style={{ width: 6, height: 6, borderRadius: 3, background: eventKindColor(e.event_kind), flexShrink: 0 }} />
                    <span style={{ flex: 1, minWidth: 0, fontSize: 12, color: 'var(--txt)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {e.ticker_name ? `[${e.ticker_name}] ` : ''}{e.title}
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}

          <button onClick={() => navigate('/memory')}
            style={{ marginTop: 14, width: '100%', padding: '8px 0', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', borderRadius: 8, background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)' }}>
            📖 메모리북에서 일정 추가/편집 →
          </button>
        </div>
      </div>

      {/* 실적 발표 캘린더 — 보유·관심종목 실적일 + 어닝 서프라이즈 (구 위치: 증권 '시장 수급') */}
      <div style={{ marginTop: 16 }}>
        <EarningsCalendar />
      </div>

      {/* 1단: 그날 일정 리스트 팝업 — 세부 창이 열려 있는 동안엔 ESC 비활성(한 번에 둘 다 닫힘 방지) */}
      {selectedDay && (
        <DayListPopup
          date={selectedDay}
          events={byDate.get(selectedDay) ?? []}
          escActive={selected === null}
          onClose={() => setSelectedDay(null)}
          onPick={(e) => setSelected(e)}
        />
      )}
      {/* 2단: 일정 세부 팝업 — 리스트 팝업 위로 스택 */}
      {selected && <EventPopup entry={selected} onClose={() => setSelected(null)} />}
      <div style={{ height: 48 }} />
    </div>
  )
}
