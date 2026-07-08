import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, type NewsWatch, type NewsBot } from '../api/client'
import ErrorBanner from '../components/ErrorBanner'
import EmptyState from '../components/EmptyState'
import { usePolling } from '../lib/usePolling'

// 키워드 ↔ 보유/관심 종목 매칭 — 키워드 문자열에 종목명/티커가 포함되면 배지 표시.
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, '')
function refTokens(name: string | null | undefined, ticker?: string): string[] {
  const out: string[] = []
  if (name && name.trim().length >= 2) out.push(norm(name))
  if (ticker && ticker.trim().length >= 2) out.push(norm(ticker))
  return out
}
function keywordMatches(keyword: string, tokenSets: string[][]): boolean {
  const kn = norm(keyword)
  if (!kn) return false
  return tokenSets.some((tokens) =>
    tokens.some((t) => kn.includes(t) || (kn.length >= 3 && t.includes(kn))),
  )
}

// 뉴스 링크는 Chrome 브라우저로 — 백엔드가 chrome.exe 실행(없으면 기본 브라우저).
function openInChrome(e: React.MouseEvent, url: string) {
  e.preventDefault()
  api.openExternal(url).catch(() => window.open(url, '_blank', 'noopener'))
}

// 뉴스 브리핑 — 키워드별로 매일 지정 시각에 Google News TOP 10 수집·텔레그램 발송.
// 키워드/시간은 인라인 편집, 카드 펼치면 최근 수집 결과(제목+링크) 표시.

function formatTs(ts: number | null): string {
  if (!ts) return '—'
  return new Date(ts * 1000).toLocaleString('ko-KR', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  })
}

const inputStyle: React.CSSProperties = {
  background: 'var(--bg-surface)', color: 'var(--txt)',
  border: '1px solid var(--border)', borderRadius: 8,
  padding: '8px 12px', fontSize: 13,
}

// FLIP 애니메이션 타이밍 — 카드가 새 위치로 부드럽게 슬라이드.
const FLIP_MS = 180
const FLIP_EASE = 'cubic-bezier(0.2, 0, 0, 1)'

const DOW = ['월', '화', '수', '목', '금', '토', '일']

function scheduleText(w: { time: string; days: number[] }): string {
  if (!w.days || w.days.length === 0 || w.days.length === 7) return `매일 ${w.time}`
  if (w.days.join() === '0,1,2,3,4') return `평일 ${w.time}`
  if (w.days.join() === '5,6') return `주말 ${w.time}`
  return `${[...w.days].sort().map((d) => DOW[d]).join('·')} ${w.time}`
}

// 요일 선택 칩 — '매일' + 월~일 토글. value 빈 배열 = 매일.
function DayPicker({ value, onChange, compact }: {
  value: number[]
  onChange: (days: number[]) => void
  compact?: boolean
}) {
  const isDaily = value.length === 0
  const chip = (active: boolean): React.CSSProperties => ({
    padding: compact ? '4px 9px' : '6px 12px',
    fontSize: compact ? 11 : 12,
    fontWeight: 600,
    cursor: 'pointer',
    borderRadius: 999,
    border: `1px solid ${active ? 'color-mix(in srgb, var(--accent) 55%, transparent)' : 'var(--border)'}`,
    background: active ? 'color-mix(in srgb, var(--accent) 18%, transparent)' : 'var(--bg-card)',
    color: active ? 'var(--accent)' : 'var(--txt-muted)',
    transition: 'all 0.15s ease',
    lineHeight: 1.2,
  })
  const toggle = (d: number) => {
    const next = value.includes(d) ? value.filter((x) => x !== d) : [...value, d].sort()
    onChange(next.length === 7 ? [] : next)
  }
  return (
    <div style={{ display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' }}>
      <button style={chip(isDaily)} onClick={() => onChange([])} title="매일 실행">매일</button>
      <span style={{ width: 1, height: 16, background: 'var(--border)' }} />
      {DOW.map((d, i) => (
        <button
          key={d}
          style={chip(!isDaily && value.includes(i))}
          onClick={() => toggle(i)}
          title={`${d}요일 ${value.includes(i) ? '제외' : '포함'}`}
        >
          {d}
        </button>
      ))}
    </div>
  )
}

// 발송 봇 선택 칩 — 키워드(워치)마다 어떤 봇으로 받을지 다중 선택. 선택 없음 = 활성 봇 전체.
function BotPicker({ bots, value, onChange, compact }: {
  bots: NewsBot[]
  value: number[]
  onChange: (ids: number[]) => void
  compact?: boolean
}) {
  if (bots.length === 0) {
    return <span style={{ fontSize: 12, color: 'var(--txt-dim)' }}>등록된 봇 없음 · ADMIN → 뉴스 봇에서 추가</span>
  }
  const chip = (active: boolean, disabled: boolean): React.CSSProperties => ({
    padding: compact ? '4px 10px' : '6px 12px',
    fontSize: compact ? 11 : 12,
    fontWeight: 700,
    cursor: disabled ? 'not-allowed' : 'pointer',
    borderRadius: 999,
    border: `1px solid ${active ? 'color-mix(in srgb, #38bdf8 55%, transparent)' : 'var(--border)'}`,
    background: active ? 'color-mix(in srgb, #38bdf8 18%, transparent)' : 'var(--bg-card)',
    color: disabled ? 'var(--txt-dim)' : active ? '#38bdf8' : 'var(--txt-muted)',
    opacity: disabled ? 0.5 : 1,
    transition: 'all 0.15s ease',
    lineHeight: 1.2,
  })
  const toggle = (id: number) => {
    onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id])
  }
  return (
    <div style={{ display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' }}>
      <span style={{ fontSize: compact ? 11 : 12, color: 'var(--txt-muted)' }}>✈️ 발송 봇</span>
      {bots.map((b) => (
        <button
          key={b.id}
          disabled={!b.enabled}
          style={chip(value.includes(b.id), !b.enabled)}
          onClick={() => b.enabled && toggle(b.id)}
          title={b.enabled ? `${b.name}로 발송 ${value.includes(b.id) ? '해제' : '선택'}` : `${b.name} (비활성)`}
        >
          {b.name}
        </button>
      ))}
    </div>
  )
}

export default function News() {
  const [watches, setWatches] = useState<NewsWatch[]>([])
  const [bots, setBots] = useState<NewsBot[]>([])
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)  // 성공 안내(초록) — 에러와 분리
  const [expanded, setExpanded] = useState<number | null>(null)
  const [fetching, setFetching] = useState<number | null>(null)
  const [fetchingAll, setFetchingAll] = useState(false)
  const [editing, setEditing] = useState<number | null>(null)
  const [editKeyword, setEditKeyword] = useState('')
  const [editTime, setEditTime] = useState('08:00')
  const [editDays, setEditDays] = useState<number[]>([])
  const [editLimit, setEditLimit] = useState(10)
  const [editBots, setEditBots] = useState<number[]>([])
  const [dragId, setDragId] = useState<number | null>(null)  // 드래그 중인 키워드 id

  // 신규 등록 폼
  const [keyword, setKeyword] = useState('')
  const [time, setTime] = useState('08:00')
  const [days, setDays] = useState<number[]>([])
  const [limitCount, setLimitCount] = useState(10)
  const [notify, setNotify] = useState(true)
  const [botIds, setBotIds] = useState<number[]>([])
  const [busy, setBusy] = useState(false)

  // 활성 봇 id (선택 기본값·"전체" 표시용)
  const enabledBotIds = bots.filter((b) => b.enabled).map((b) => b.id)
  const botName = (id: number) => bots.find((b) => b.id === id)?.name ?? `#${id}`
  // 워치의 실제 발송 봇 이름들 (bot_ids 비어 있으면 활성 봇 전체)
  const watchBotNames = (w: NewsWatch): string[] => {
    const ids = w.bot_ids && w.bot_ids.length ? w.bot_ids : enabledBotIds
    return ids.map(botName)
  }

  // 보유/관심 종목 토큰 — 키워드 옆 배지용 (마운트 시 1회 로드)
  const [heldTokens, setHeldTokens] = useState<string[][]>([])
  const [watchTokens, setWatchTokens] = useState<string[][]>([])
  useEffect(() => {
    let alive = true
    api.getHoldings()
      .then((r) => { if (alive) setHeldTokens(r.items.map((h) => refTokens(h.name, h.ticker || h.symbol.split('.')[0]))) })
      .catch(() => {})
    api.getWatchlist()
      .then((r) => { if (alive) setWatchTokens(r.items.map((w) => refTokens(w.label || w.name, w.ticker || w.symbol.split('.')[0]))) })
      .catch(() => {})
    api.listNewsBots()
      .then((r) => { if (alive) { setBots(r); setBotIds(r.filter((b) => b.enabled).map((b) => b.id)) } })
      .catch(() => {})
    return () => { alive = false }
  }, [])

  // 드래그/재배치 진행 중에는 polling refresh가 낙관적 순서를 덮지 않도록 가드.
  const dragBusy = useRef(false)
  const refresh = useCallback(() => {
    if (dragBusy.current) return
    api.listNewsWatches().then((ws) => { if (!dragBusy.current) setWatches(ws) }).catch((e) => setError(String(e)))
  }, [])

  usePolling(refresh, 60_000, dragId === null)

  const handleCreate = async () => {
    if (!keyword.trim()) return
    setBusy(true)
    try {
      const w = await api.createNewsWatch({ keyword: keyword.trim(), time, days, limit_count: limitCount, notify_telegram: notify, bot_ids: botIds })
      setKeyword('')
      refresh()
      // 등록 직후 바로 한 번 수집해서 결과를 보여줌
      setFetching(w.id)
      await api.fetchNewsNow(w.id).catch(() => {})
      setFetching(null)
      setExpanded(w.id)
      refresh()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  const handleFetchNow = async (w: NewsWatch) => {
    setFetching(w.id)
    try {
      await api.fetchNewsNow(w.id)
      setExpanded(w.id)
      refresh()
    } catch (e) {
      setError(String(e))
    } finally {
      setFetching(null)
    }
  }

  const handleFetchAll = async () => {
    if (watches.filter((w) => w.enabled).length === 0) {
      setError('수집할 활성 키워드가 없습니다. 먼저 키워드를 등록/활성화하세요.')
      return
    }
    setFetchingAll(true)
    try {
      const r = await api.fetchAllNewsWatches()
      const total = r.results.reduce((s, x) => s + (x.count || 0), 0)
      setNotice(`✅ ${r.ran}개 키워드 일괄 수집 완료 · 총 ${total}건`)
      setTimeout(() => setNotice(null), 4000)
      refresh()
    } catch (e) {
      setError(String(e))
    } finally {
      setFetchingAll(false)
    }
  }

  const startEdit = (w: NewsWatch) => {
    setEditing(w.id)
    setEditKeyword(w.keyword)
    setEditTime(w.time)
    setEditDays(w.days ?? [])
    setEditLimit(w.limit_count ?? 10)
    setEditBots(w.bot_ids && w.bot_ids.length ? w.bot_ids : enabledBotIds)
  }

  const saveEdit = async (w: NewsWatch) => {
    try {
      await api.updateNewsWatch(w.id, { keyword: editKeyword.trim(), time: editTime, days: editDays, limit_count: editLimit, bot_ids: editBots })
      setEditing(null)
      refresh()
    } catch (e) {
      setError(String(e))
    }
  }

  const remove = (w: NewsWatch) => {
    if (!window.confirm(`"${w.keyword}" 브리핑을 삭제할까요?`)) return
    api.deleteNewsWatch(w.id).then(refresh).catch((e) => setError(String(e)))
  }

  // ── 드래그 앤 드롭 순서 변경 (FLIP 애니메이션) ──────────────────────────────
  // 카드를 끌면 hover한 카드 자리로 실시간 이동, 카드들은 새 위치로 부드럽게 슬라이드.
  // 놓으면 최종 순서를 서버에 저장. 라이브러리 없이 Web Animations API로 FLIP 구현.
  const cardRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  const firstRects = useRef<Map<number, DOMRect>>(new Map())
  const orderChanged = useRef(false)
  const animating = useRef(false)  // FLIP 진행 중 재배치 보류(역변환 프레임 오탐·진동 방지)

  const setCardRef = useCallback((id: number, el: HTMLDivElement | null) => {
    if (el) cardRefs.current.set(id, el)
    else cardRefs.current.delete(id)
  }, [])

  // 재배치 직전 현재 카드 위치를 기록(FLIP의 First). 진행 중 애니메이션은 끝내 실제 레이아웃 측정.
  const captureRects = () => {
    const m = new Map<number, DOMRect>()
    cardRefs.current.forEach((el, id) => {
      el.getAnimations().forEach((a) => a.finish())
      m.set(id, el.getBoundingClientRect())
    })
    firstRects.current = m
  }

  // watches 순서가 바뀐 뒤(Last) First와의 차이만큼 역변환→0으로 애니메이션(slide).
  useLayoutEffect(() => {
    const first = firstRects.current
    if (first.size === 0) return
    firstRects.current = new Map()
    const anims: Animation[] = []
    cardRefs.current.forEach((el, id) => {
      const before = first.get(id)
      if (!before) return
      const dy = before.top - el.getBoundingClientRect().top
      if (Math.abs(dy) < 1) return
      anims.push(el.animate(
        [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
        { duration: FLIP_MS, easing: FLIP_EASE },
      ))
    })
    if (anims.length) {
      animating.current = true
      Promise.allSettled(anims.map((a) => a.finished)).then(() => { animating.current = false })
    }
  }, [watches])

  const handleDragStart = (e: React.DragEvent, id: number) => {
    setDragId(id)
    dragBusy.current = true
    orderChanged.current = false
    e.dataTransfer.effectAllowed = 'move'
    try { e.dataTransfer.setData('text/plain', String(id)) } catch { /* Firefox 요구 */ }
    // 드래그 고스트는 그립이 아닌 카드 전체로 — 커서 위치 기준으로 잡힌 것처럼 보이게.
    const card = cardRefs.current.get(id)
    if (card) {
      const r = card.getBoundingClientRect()
      e.dataTransfer.setDragImage(card, e.clientX - r.left, e.clientY - r.top)
    }
  }

  const handleDragOverCard = (e: React.DragEvent, overId: number) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    // FLIP 슬라이드가 끝날 때까지 재배치 보류 — 역변환 프레임의 hit-test 오탐(진동) 차단.
    if (animating.current || dragId === null || dragId === overId) return
    const from = watches.findIndex((w) => w.id === dragId)
    const to = watches.findIndex((w) => w.id === overId)
    if (from === -1 || to === -1 || from === to) return
    captureRects()
    const next = [...watches]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    orderChanged.current = true
    setWatches(next)
  }

  const handleDragEnd = () => {
    setDragId(null)
    if (!orderChanged.current) { dragBusy.current = false; return }
    orderChanged.current = false
    // 낙관적 저장 — 성공 시 상태가 이미 정답이라 refresh 불필요(stale 응답 revert 방지).
    // 실패 시에만 서버 순서로 재동기화.
    api.reorderNewsWatches(watches.map((w) => w.id))
      .then(() => { dragBusy.current = false })
      .catch((e) => { dragBusy.current = false; setError(String(e)); refresh() })
  }

  const toggle = (w: NewsWatch) =>
    api.updateNewsWatch(w.id, { enabled: !w.enabled }).then(refresh).catch((e) => setError(String(e)))

  const toggleNotify = (w: NewsWatch) =>
    api.updateNewsWatch(w.id, { notify_telegram: !w.notify_telegram }).then(refresh).catch((e) => setError(String(e)))

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div className="page-title" style={{ marginBottom: 0 }}>뉴스 브리핑</div>
        <button onClick={handleFetchAll} disabled={fetchingAll}
          style={{ marginLeft: 'auto', padding: '7px 16px', fontSize: 12, fontWeight: 700, cursor: 'pointer', borderRadius: 8,
            background: 'linear-gradient(135deg, var(--accent), var(--accent-p))', color: '#fff', border: 'none', opacity: fetchingAll ? 0.6 : 1 }}>
          {fetchingAll ? '수집 중…' : '⚡ 전체 수집'}
        </button>
      </div>
      <div style={{ height: 12 }} />

      <ErrorBanner message={notice} onDismiss={() => setNotice(null)} tone="notice" />
      <ErrorBanner message={error} onDismiss={() => setError(null)} />

      <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginBottom: 16, lineHeight: 1.6 }}>
        키워드를 등록하면 매일 지정한 시각에 Google 뉴스 주요 기사 TOP 10(제목+링크)을 수집하고,
        텔레그램 알림이 켜진 키워드는 봇으로도 전송됩니다. 주식 공부·시황 파악용으로 활용하세요.
      </div>

      {/* 등록 카드 — 키워드 줄 + 일정 줄 */}
      <div className="section-card">
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 12 }}>
          <input
            style={{ ...inputStyle, flex: 1, minWidth: 200, fontSize: 14, padding: '10px 14px' }}
            placeholder="키워드 (예: 삼성전자, 미국 금리, 반도체)"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleCreate() }}
          />
          <button
            onClick={handleCreate}
            disabled={busy || !keyword.trim()}
            style={{
              padding: '10px 22px', fontSize: 13, fontWeight: 700, cursor: 'pointer',
              background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 10,
              opacity: !keyword.trim() || busy ? 0.5 : 1, whiteSpace: 'nowrap',
              boxShadow: keyword.trim() ? '0 2px 10px color-mix(in srgb, var(--accent) 35%, transparent)' : 'none',
            }}
          >
            {busy ? '등록 중…' : '＋ 브리핑 추가'}
          </button>
        </div>
        <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
          <DayPicker value={days} onChange={setDays} />
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--txt-muted)' }}>
            🕗 <input style={{ ...inputStyle, width: 150, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }} type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--txt-muted)' }}>
            TOP
            <select style={{ ...inputStyle, width: 64, fontWeight: 600 }} value={limitCount} onChange={(e) => setLimitCount(Number(e.target.value))}>
              {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            건
          </span>
          <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--txt-muted)', cursor: 'pointer' }}>
            <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> ✈️ 텔레그램 발송
          </label>
          <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--accent)', fontWeight: 600 }}>
            {scheduleText({ time, days })} · TOP {limitCount} 수집
          </span>
        </div>
        {notify && (
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
            <BotPicker bots={bots} value={botIds} onChange={setBotIds} />
            {bots.length > 0 && (
              <span style={{ fontSize: 11, color: 'var(--txt-dim)' }}>
                {botIds.length === 0 ? '선택 없음 → 활성 봇 전체로 발송' : `${botIds.map(botName).join(', ')}로 발송`}
              </span>
            )}
          </div>
        )}
      </div>

      {/* 키워드 카드 목록 */}
      {watches.length === 0 ? (
        <div className="section-card">
          <EmptyState icon="📰" message="등록된 키워드가 없습니다." hint="위에서 첫 키워드를 추가해 보세요." />
        </div>
      ) : (
        watches.map((w) => (
          <div
            key={w.id}
            ref={(el) => setCardRef(w.id, el)}
            className="section-card"
            onDragOver={(e) => handleDragOverCard(e, w.id)}
            onDrop={(e) => e.preventDefault()}
            style={{
              opacity: dragId === w.id ? 0.4 : w.enabled ? 1 : 0.55,
              outline: dragId === w.id ? '2px dashed color-mix(in srgb, var(--accent) 60%, transparent)' : undefined,
              outlineOffset: 3,
              transition: dragId === w.id ? 'none' : 'opacity 0.15s ease',
            }}
          >
            {/* 카드 헤더 */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              {/* 드래그 핸들 — 잡고 끌어 순서 변경 (그립에서만 드래그 시작 → 본문 텍스트 선택 보존) */}
              <span
                draggable={editing !== w.id}
                onDragStart={(e) => handleDragStart(e, w.id)}
                onDragEnd={handleDragEnd}
                title="드래그하여 순서 변경"
                style={{
                  cursor: editing === w.id ? 'default' : 'grab',
                  color: 'var(--txt-dim)', fontSize: 16, lineHeight: 1,
                  userSelect: 'none', padding: '2px 3px', borderRadius: 5,
                  alignSelf: 'stretch', display: 'flex', alignItems: 'center',
                }}
                onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--txt-muted)')}
                onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--txt-dim)')}
              >
                ⠿
              </span>
              {editing === w.id ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: 1 }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <input style={{ ...inputStyle, width: 200 }} value={editKeyword} onChange={(e) => setEditKeyword(e.target.value)} />
                    <span style={{ fontSize: 12, color: 'var(--txt-muted)' }}>🕗</span>
                    <input style={{ ...inputStyle, width: 150, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }} type="time" value={editTime} onChange={(e) => setEditTime(e.target.value)} />
                    <span style={{ fontSize: 12, color: 'var(--txt-muted)' }}>TOP</span>
                    <select style={{ ...inputStyle, width: 64, fontWeight: 600 }} value={editLimit} onChange={(e) => setEditLimit(Number(e.target.value))}>
                      {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
                    </select>
                    <button onClick={() => saveEdit(w)} style={{ padding: '6px 16px', fontSize: 12, fontWeight: 700, cursor: 'pointer', background: 'var(--accent)', color: '#fff', border: 'none', borderRadius: 8 }}>저장</button>
                    <button onClick={() => setEditing(null)} style={{ padding: '6px 12px', fontSize: 12, cursor: 'pointer', background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)', borderRadius: 8 }}>취소</button>
                  </div>
                  <DayPicker value={editDays} onChange={setEditDays} compact />
                  <BotPicker bots={bots} value={editBots} onChange={setEditBots} compact />
                </div>
              ) : (
                <>
                  <span
                    onClick={() => startEdit(w)}
                    title="클릭하여 키워드/요일/시간 편집"
                    style={{ fontSize: 15, fontWeight: 700, color: 'var(--txt)', cursor: 'pointer' }}
                  >
                    📰 {w.keyword}
                  </span>
                  {keywordMatches(w.keyword, heldTokens) && (
                    <span className="news-tag news-tag-held" title="보유 중인 종목과 관련된 키워드입니다">💼 보유</span>
                  )}
                  {keywordMatches(w.keyword, watchTokens) && (
                    <span className="news-tag news-tag-watch" title="관심 종목에 등록된 종목과 관련된 키워드입니다">⭐ 관심</span>
                  )}
                  <span
                    onClick={() => startEdit(w)}
                    title="클릭하여 키워드/요일/시간 편집"
                    style={{
                      fontSize: 12, color: 'var(--accent)', fontWeight: 600, cursor: 'pointer',
                      background: 'color-mix(in srgb, var(--accent) 12%, transparent)',
                      border: '1px solid color-mix(in srgb, var(--accent) 30%, transparent)',
                      borderRadius: 999, padding: '3px 10px',
                    }}
                  >
                    {scheduleText(w)} · TOP {w.limit_count ?? 10} · 편집
                  </span>
                  <button
                    onClick={() => toggleNotify(w)}
                    title="텔레그램 발송 켜기/끄기"
                    style={{ fontSize: 11, cursor: 'pointer', background: 'none', border: 'none', color: w.notify_telegram ? '#38bdf8' : 'var(--txt-dim)' }}
                  >
                    ✈️ {w.notify_telegram ? '알림 ON' : '알림 OFF'}
                  </button>
                  {w.notify_telegram && bots.length > 0 && (
                    <span
                      onClick={() => startEdit(w)}
                      title="클릭하여 발송 봇 변경"
                      style={{ display: 'flex', gap: 4, alignItems: 'center', cursor: 'pointer' }}
                    >
                      {watchBotNames(w).map((n) => (
                        <span key={n} style={{ fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 999, background: 'color-mix(in srgb, #38bdf8 14%, transparent)', color: '#38bdf8' }}>{n}</span>
                      ))}
                    </span>
                  )}
                </>
              )}
              <span style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
                <button onClick={() => handleFetchNow(w)} disabled={fetching === w.id}
                  style={{ padding: '4px 10px', fontSize: 12, cursor: 'pointer', background: 'rgba(16,185,129,0.12)', color: '#34d399', border: '1px solid rgba(16,185,129,0.3)', borderRadius: 6 }}>
                  {fetching === w.id ? '수집 중…' : '지금 수집'}
                </button>
                <button onClick={() => setExpanded(expanded === w.id ? null : w.id)}
                  style={{ padding: '4px 10px', fontSize: 12, cursor: 'pointer', background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)', borderRadius: 6 }}>
                  {expanded === w.id ? '접기 ▴' : `뉴스 ${w.last_items.length}건 ▾`}
                </button>
                {editing !== w.id && (
                  <button onClick={() => startEdit(w)}
                    style={{ padding: '4px 10px', fontSize: 12, cursor: 'pointer', background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)', borderRadius: 6 }}>
                    수정
                  </button>
                )}
                <button onClick={() => toggle(w)}
                  style={{ padding: '4px 10px', fontSize: 12, cursor: 'pointer', background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)', borderRadius: 6 }}>
                  {w.enabled ? '일시정지' : '재개'}
                </button>
                <button onClick={() => remove(w)}
                  style={{ padding: '4px 10px', fontSize: 12, cursor: 'pointer', background: 'rgba(239,68,68,0.08)', color: 'var(--error)', border: '1px solid rgba(239,68,68,0.25)', borderRadius: 6 }}>
                  삭제
                </button>
              </span>
            </div>

            <div style={{ display: 'flex', gap: 18, fontSize: 12, color: 'var(--txt-muted)', marginTop: 10 }}>
              <span>다음 수집: {w.enabled ? formatTs(w.next_run_at) : '일시정지'}</span>
              <span>마지막 수집: {formatTs(w.last_run_at)}</span>
            </div>

            {/* 뉴스 목록 */}
            {expanded === w.id && (
              <div style={{ marginTop: 14, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                {w.last_items.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>
                    아직 수집된 뉴스가 없습니다. "지금 수집"을 눌러보세요.
                  </div>
                ) : (
                  <ol style={{ margin: 0, paddingLeft: 22, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {w.last_items.map((it, i) => (
                      <li key={i} style={{ fontSize: 13, lineHeight: 1.5 }}>
                        <a
                          href={it.link}
                          onClick={(e) => openInChrome(e, it.link)}
                          style={{ color: 'var(--txt)', textDecoration: 'none', cursor: 'pointer' }}
                          onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--accent)')}
                          onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--txt)')}
                        >
                          {it.title}
                        </a>
                        <span style={{ fontSize: 11, color: 'var(--txt-muted)', marginLeft: 6 }}>
                          {it.source}
                          {it.published && !isNaN(new Date(it.published).getTime()) &&
                            ` · ${new Date(it.published).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' })}`}
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            )}
          </div>
        ))
      )}
    </div>
  )
}
