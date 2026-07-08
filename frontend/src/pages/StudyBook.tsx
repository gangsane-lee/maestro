import { type CSSProperties, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { api, type StudyEntry, type StudyEntryDraft } from '../api/client'
import LoadingOverlay from '../components/LoadingOverlay'
import StudyCalendar from '../components/StudyCalendar'
import CompanyPopup from '../components/CompanyPopup'
import { MemoryBookContext } from '../contexts/memorybook'
import { localDate } from '../lib/date'

// ── 공통 유틸 ──────────────────────────────────────────────────────────────────
const KINDS: Record<string, string> = { event: '📅 이벤트', ticker: '🏢 종목', sector: '🏭 섹터', concept: '💡 개념' }
const EVENT_KINDS: Record<string, string> = { earnings: '실적', rate: '금리', election: '선거', product: '제품', macro: '매크로', other: '기타' }
const sentColor = (s: string) => (s === 'bull' ? 'var(--pnl-up)' : s === 'bear' ? 'var(--pnl-down)' : 'var(--txt-muted)')
const sentIcon = (s: string) => (s === 'bull' ? '▲' : s === 'bear' ? '▼' : '·')
const impColor = (n: number) => (n >= 5 ? '#ef4444' : n >= 4 ? '#fb923c' : n >= 3 ? '#fbbf24' : 'var(--txt-muted)')

const INPUT: CSSProperties = { padding: '6px 9px', fontSize: 13, background: 'var(--bg-surface)', color: 'var(--txt)', border: '1px solid var(--border)', borderRadius: 7 }
const CHIP: CSSProperties = { fontSize: 10.5, fontWeight: 700, padding: '2px 8px', borderRadius: 999 }
const SMALL_BTN: CSSProperties = { padding: '3px 9px', fontSize: 11, fontWeight: 700, cursor: 'pointer', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--txt-muted)' }

function Badges({ e }: { e: { kind: string; ticker: string; ticker_name?: string; ticker_market?: string; sector: string; importance: number; sentiment: string; event_date?: string; event_kind?: string; tags: string[] } }) {
  const tkLabel = e.ticker_name || e.ticker
  return (
    <span style={{ display: 'inline-flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
      {e.ticker_market && <span style={{ ...CHIP, background: e.ticker_market === 'KR' ? 'rgba(34,197,94,0.16)' : 'rgba(96,165,250,0.16)', color: e.ticker_market === 'KR' ? '#22c55e' : '#60a5fa' }}>{e.ticker_market === 'KR' ? '국장' : '미장'}</span>}
      {e.ticker && <span style={{ ...CHIP, background: 'rgba(59,130,246,0.14)', color: '#60a5fa' }}>{tkLabel}</span>}
      {e.sector && <span style={{ ...CHIP, background: 'var(--bg-surface)', color: 'var(--txt-muted)' }}>{e.sector}</span>}
      {e.kind === 'event' && e.event_date && <span style={{ ...CHIP, background: 'rgba(167,139,250,0.16)', color: '#a78bfa' }}>{e.event_date}{e.event_kind ? ` · ${EVENT_KINDS[e.event_kind] ?? e.event_kind}` : ''}</span>}
      <span style={{ ...CHIP, background: 'transparent', color: impColor(e.importance) }} title="중요도">{'★'.repeat(Math.max(1, Math.min(5, e.importance)))}</span>
      <span style={{ ...CHIP, background: 'transparent', color: sentColor(e.sentiment) }} title="방향성">{sentIcon(e.sentiment)}</span>
      {(e.tags ?? []).map((t) => <span key={t} style={{ ...CHIP, background: 'var(--bg-surface)', color: 'var(--txt-dim)' }}>#{t}</span>)}
    </span>
  )
}

// ── 분석 미리보기: 한 초안 편집 카드 ─────────────────────────────────────────────
function DraftCard({ d, onChange, onRemove }: { d: StudyEntryDraft; onChange: (p: Partial<StudyEntryDraft>) => void; onRemove: () => void }) {
  return (
    <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 10, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <select value={d.kind} onChange={(e) => onChange({ kind: e.target.value })} style={{ ...INPUT, width: 110 }}>
          {Object.entries(KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <input value={d.title} onChange={(e) => onChange({ title: e.target.value })} placeholder="제목" style={{ ...INPUT, flex: '1 1 220px' }} />
        <button onClick={onRemove} style={{ ...SMALL_BTN, color: 'var(--error)' }} title="이 항목 제외">✕</button>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input value={d.ticker} onChange={(e) => onChange({ ticker: e.target.value })} placeholder="종목코드/티커" style={{ ...INPUT, width: 130 }} />
        <input value={d.sector} onChange={(e) => onChange({ sector: e.target.value })} placeholder="섹터" style={{ ...INPUT, width: 120 }} />
        {d.kind === 'event' && <input value={d.event_date} onChange={(e) => onChange({ event_date: e.target.value })} placeholder="YYYY-MM-DD" style={{ ...INPUT, width: 130 }} />}
        {d.kind === 'event' && (
          <select value={d.event_kind} onChange={(e) => onChange({ event_kind: e.target.value })} style={{ ...INPUT, width: 100 }}>
            <option value="">유형</option>{Object.entries(EVENT_KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        )}
        <select value={d.importance} onChange={(e) => onChange({ importance: Number(e.target.value) })} style={{ ...INPUT, width: 90 }} title="중요도">
          {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>★{n}</option>)}
        </select>
        <select value={d.sentiment} onChange={(e) => onChange({ sentiment: e.target.value })} style={{ ...INPUT, width: 100 }}>
          <option value="bull">▲ 강세</option><option value="neutral">· 중립</option><option value="bear">▼ 약세</option>
        </select>
        <input value={(d.tags ?? []).join(', ')} onChange={(e) => onChange({ tags: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} placeholder="태그(쉼표)" style={{ ...INPUT, flex: '1 1 160px' }} />
      </div>
      <textarea value={d.summary} onChange={(e) => onChange({ summary: e.target.value })} placeholder="요약" rows={2} style={{ ...INPUT, resize: 'vertical' }} />
      <textarea value={d.body} onChange={(e) => onChange({ body: e.target.value })} placeholder="정리 내용(마크다운)" rows={3} style={{ ...INPUT, resize: 'vertical', fontFamily: 'var(--font-mono, monospace)', fontSize: 12 }} />
    </div>
  )
}

// ── 책의 한 카드(저장된 entry) ───────────────────────────────────────────────────
function EntryCard({ e, onReload }: { e: StudyEntry; onReload: () => void }) {
  const [openBody, setOpenBody] = useState(false)
  const [editing, setEditing] = useState(false)
  const [ev, setEv] = useState({ title: e.title, summary: e.summary, body: e.body, importance: e.importance, sentiment: e.sentiment, ticker: e.ticker, sector: e.sector, event_date: e.event_date, tags: (e.tags ?? []).join(', ') })

  const save = async () => {
    await api.updateStudyEntry(e.id, {
      title: ev.title, summary: ev.summary, body: ev.body, importance: Number(ev.importance),
      sentiment: ev.sentiment, ticker: ev.ticker, sector: ev.sector, event_date: ev.event_date,
      tags: ev.tags.split(',').map((s) => s.trim()).filter(Boolean),
    })
    setEditing(false); onReload()
  }
  const togglePin = async () => { await api.updateStudyEntry(e.id, { pinned: !e.pinned }); onReload() }
  const del = async () => { if (window.confirm(`"${e.title}" 삭제할까요?`)) { await api.deleteStudyEntry(e.id); onReload() } }

  if (editing) {
    return (
      <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--accent)', borderRadius: 8, padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <input value={ev.title} onChange={(e2) => setEv((v) => ({ ...v, title: e2.target.value }))} style={INPUT} />
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <input value={ev.ticker} onChange={(e2) => setEv((v) => ({ ...v, ticker: e2.target.value }))} placeholder="티커" style={{ ...INPUT, width: 110 }} />
          <input value={ev.sector} onChange={(e2) => setEv((v) => ({ ...v, sector: e2.target.value }))} placeholder="섹터" style={{ ...INPUT, width: 110 }} />
          {e.kind === 'event' && <input value={ev.event_date} onChange={(e2) => setEv((v) => ({ ...v, event_date: e2.target.value }))} placeholder="YYYY-MM-DD" style={{ ...INPUT, width: 120 }} />}
          <select value={ev.importance} onChange={(e2) => setEv((v) => ({ ...v, importance: Number(e2.target.value) }))} style={{ ...INPUT, width: 80 }}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>★{n}</option>)}</select>
          <select value={ev.sentiment} onChange={(e2) => setEv((v) => ({ ...v, sentiment: e2.target.value }))} style={{ ...INPUT, width: 95 }}><option value="bull">▲강세</option><option value="neutral">·중립</option><option value="bear">▼약세</option></select>
          <input value={ev.tags} onChange={(e2) => setEv((v) => ({ ...v, tags: e2.target.value }))} placeholder="태그(쉼표)" style={{ ...INPUT, flex: '1 1 140px' }} />
        </div>
        <textarea value={ev.summary} onChange={(e2) => setEv((v) => ({ ...v, summary: e2.target.value }))} rows={2} style={{ ...INPUT, resize: 'vertical' }} />
        <textarea value={ev.body} onChange={(e2) => setEv((v) => ({ ...v, body: e2.target.value }))} rows={3} style={{ ...INPUT, resize: 'vertical', fontFamily: 'var(--font-mono, monospace)', fontSize: 12 }} />
        <div style={{ display: 'flex', gap: 6 }}>
          <button onClick={save} className="dash-btn-accent" style={{ padding: '5px 14px', fontSize: 12 }}>저장</button>
          <button onClick={() => setEditing(false)} style={SMALL_BTN}>취소</button>
        </div>
      </div>
    )
  }

  return (
    <div style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {e.pinned && <span title="고정">📌</span>}
            <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--txt)' }}>{e.title}</span>
          </div>
          {e.summary && <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginTop: 3, lineHeight: 1.5 }}>{e.summary}</div>}
          <div style={{ marginTop: 6 }}><Badges e={e} /></div>
          {openBody && e.body && (
            <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, color: 'var(--txt)', background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 6, padding: 10, marginTop: 8, fontFamily: 'var(--font-mono, monospace)' }}>{e.body}</pre>
          )}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flexShrink: 0 }}>
          {e.body && <button onClick={() => setOpenBody((v) => !v)} style={SMALL_BTN} title="펼치기">{openBody ? '접기' : '펼치기'}</button>}
          <button onClick={togglePin} style={SMALL_BTN} title="고정">{e.pinned ? '고정해제' : '고정'}</button>
          <button onClick={() => setEditing(true)} style={SMALL_BTN}>✏️</button>
          <button onClick={del} style={{ ...SMALL_BTN, color: 'var(--error)' }}>🗑️</button>
        </div>
      </div>
    </div>
  )
}

// ── 메인 ───────────────────────────────────────────────────────────────────────
export default function StudyBook() {
  // 입력/분석은 Context(앱 레벨) — 탭별 독립 + 다른 탭 갔다 와도 유지. 저장 데이터는 통합.
  const mb = useContext(MemoryBookContext)
  const {
    tabs, activeTab, setActiveTab, addTab, closeTab, analyzingTabs,
    raw, setRaw, images, uploading, uploadFiles, removeImage,
    drafts, patchDraft, removeDraft, clearDrafts,
    analyzing, analyzeStartedAt, saving, error: err, setError: setErr,
    savedTick, analyze, saveDrafts,
  } = mb

  // 책 조회 상태는 페이지 로컬 (검색/필터 바뀌면 재조회). 데이터는 탭과 무관하게 통합.
  const [entries, setEntries] = useState<StudyEntry[]>([])
  const [events, setEvents] = useState<StudyEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [kindFilter, setKindFilter] = useState('')
  const [openChap, setOpenChap] = useState<Set<string>>(new Set())
  const [companyQ, setCompanyQ] = useState('')   // 기업 검색
  const [popup, setPopup] = useState<{ ticker: string; name: string; market: string; entries: StudyEntry[] } | null>(null)
  const [revisions, setRevisions] = useState<{ id: number; status: string; created_at: number; live_count: number; titles: string | null }[]>([])
  const [showHistory, setShowHistory] = useState(false)
  // 분석 경과시간(초) — analyzeStartedAt(Context, 탭별 유지)에서 직접 파생.
  // state에 누적하지 않아 메모 탭 전환·다른 메인 탭 다녀와도(remount) 0으로 리셋되지 않고 그대로 이어진다.
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!analyzing || !analyzeStartedAt) return
    const id = setInterval(() => setTick((t) => t + 1), 200)
    return () => clearInterval(id)
  }, [analyzing, analyzeStartedAt])
  const elapsed = (analyzing && analyzeStartedAt) ? (Date.now() - analyzeStartedAt) / 1000 : 0

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [e, c, rv] = await Promise.all([
        api.getStudyEntries({ q: q.trim(), kind: kindFilter }),   // 데이터 통합(탭 분리 없음)
        api.getStudyCalendar('', ''),                              // 전체 일정(년/주 보기)
        api.getStudyRevisions(),
      ])
      setEntries(e.items); setEvents(c.items); setRevisions(rv.items); setErr(null)
    } catch (e2) { setErr(String(e2)) } finally { setLoading(false) }
  }, [q, kindFilter, setErr])
  useEffect(() => { load() }, [load])
  // 저장(savedTick) 후 책 갱신
  useEffect(() => { if (savedTick) load() }, [savedTick])  // eslint-disable-line react-hooks/exhaustive-deps

  const revert = async (id: number) => {
    if (!window.confirm('이 반영을 원복(삭제)할까요? 해당 커밋이 만든 항목이 모두 삭제됩니다.')) return
    try { await api.revertStudyRevision(id); await load() } catch (e) { setErr(String(e)) }
  }

  // 책 챕터: 비-이벤트 entry를 섹터→티커로 그룹, 개념은 별도
  const { chapters, concepts } = useMemo(() => {
    const nonEvent = entries.filter((e) => e.kind !== 'event')
    const chap = nonEvent.filter((e) => e.kind === 'ticker' || e.kind === 'sector')
    const con = nonEvent.filter((e) => e.kind === 'concept')
    const bySector = new Map<string, Map<string, StudyEntry[]>>()
    for (const e of chap) {
      const s = e.sector || '기타'
      const t = e.ticker || '섹터 전반'
      if (!bySector.has(s)) bySector.set(s, new Map())
      const m = bySector.get(s)!
      m.set(t, [...(m.get(t) ?? []), e])
    }
    const chapters = [...bySector.entries()].map(([sector, m]) => ({
      sector, tickers: [...m.entries()].map(([ticker, list]) => ({ ticker, list })),
    }))
    return { chapters, concepts: con }
  }, [entries])

  const toggleChap = (key: string) => setOpenChap((s) => { const n = new Set(s); n.has(key) ? n.delete(key) : n.add(key); return n })

  // 기존 종목(챕터) 집합 — 미리보기에서 "기존에 추가 vs 신규" 구분용
  const existingTickers = useMemo(() => new Set(entries.filter((e) => e.ticker).map((e) => e.ticker)), [entries])
  const draftSummary = useMemo(() => {
    if (!drafts) return null
    const byKind: Record<string, number> = {}
    const tickers = new Set<string>()
    for (const d of drafts) { byKind[d.kind] = (byKind[d.kind] ?? 0) + 1; if (d.ticker) tickers.add(d.ticker) }
    return {
      byKind,
      addTo: [...tickers].filter((t) => existingTickers.has(t)),
      fresh: [...tickers].filter((t) => !existingTickers.has(t)),
    }
  }, [drafts, existingTickers])

  const exportMd = () => {
    const lines: string[] = ['# 🧠 경제 메모리북', '']
    if (events.length) {
      lines.push('## 📅 일정')
      for (const ev of events) lines.push(`- ${ev.event_date} ${ev.title}${ev.ticker ? ` (${ev.ticker})` : ''}`)
      lines.push('')
    }
    for (const c of chapters) {
      lines.push(`## ${c.sector}`)
      for (const t of c.tickers) {
        lines.push(`### ${t.ticker}`)
        for (const e of t.list) { lines.push(`- **${e.title}** — ${e.summary}`); if (e.body) lines.push(`  \n${e.body}\n`) }
      }
    }
    if (concepts.length) { lines.push('## 💡 아이디어/개념'); for (const e of concepts) lines.push(`- **${e.title}** — ${e.summary}`) }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown' })
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `메모리북_${localDate(new Date())}.md`; a.click(); URL.revokeObjectURL(a.href)
  }

  return (
    <div>
      <div className="page-title">🧠 메모리북</div>

      {/* 입력 탭 — 탭별로 독립 입력/분석(병렬). 저장된 데이터는 모든 탭 통합으로 아래에 함께 표시 */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 6 }}>
        {tabs.map((t) => (
          <span key={t} style={{ display: 'inline-flex', alignItems: 'center', borderRadius: 999, overflow: 'hidden',
            border: `1px solid ${activeTab === t ? 'transparent' : 'var(--border)'}`,
            background: activeTab === t ? 'linear-gradient(135deg, var(--accent), var(--accent-p))' : 'var(--bg-card)' }}>
            <button onClick={() => setActiveTab(t)} style={{ padding: '6px 12px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', border: 'none', background: 'transparent', color: activeTab === t ? '#fff' : 'var(--txt-muted)' }}>
              {analyzingTabs.includes(t) && <span style={{ marginRight: 5 }}>⏳</span>}📝 {t}
            </button>
            {tabs.length > 1 && (
              <button onClick={() => closeTab(t)} title="탭 닫기" style={{ padding: '6px 8px 6px 2px', fontSize: 11, cursor: 'pointer', border: 'none', background: 'transparent', color: activeTab === t ? '#fff' : 'var(--txt-dim)' }}>✕</button>
            )}
          </span>
        ))}
        <button onClick={addTab} style={{ ...SMALL_BTN, padding: '6px 12px', fontSize: 12 }}>＋ 입력 탭</button>
      </div>
      <div style={{ fontSize: 10.5, color: 'var(--txt-dim)', marginBottom: 12 }}>탭은 입력/분석을 병렬로 진행하기 위한 작업 공간입니다. 저장하면 모두 한 책으로 통합됩니다.</div>

      {/* 빠른 기입 */}
      <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 16px', marginBottom: 16 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--txt)', marginBottom: 8 }}>✍️ 빠른 기입 <span style={{ fontSize: 11, color: 'var(--txt-dim)', fontWeight: 400 }}>· 생각·찌라시·실적·아이디어 무엇이든. 에이전트가 분해·분류합니다 (Ctrl+Enter 분석)</span></div>
        <textarea
          value={raw}
          onChange={(e) => setRaw(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) analyze() }}
          onPaste={(e) => { const imgs = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/')); if (imgs.length) { e.preventDefault(); uploadFiles(imgs) } }}
          placeholder="예) 마이크론 HBM3E 양산 본격화로 메모리 업황 좋아질 듯. 6/19 마이크론 실적 발표 주목. 삼전도 HBM 추격 중.  (찌라시·차트 이미지는 Ctrl+V로 붙여넣기 가능)"
          rows={4}
          style={{ ...INPUT, width: '100%', resize: 'vertical', boxSizing: 'border-box' }}
        />
        {/* 첨부 이미지 썸네일 */}
        {(images.length > 0 || uploading) && (
          <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {images.map((img, i) => (
              <div key={img.path} style={{ position: 'relative' }}>
                <img src={`/api/system/file?path=${encodeURIComponent(img.path)}`} alt={img.name} style={{ width: 64, height: 64, objectFit: 'cover', borderRadius: 6, border: '1px solid var(--border)' }} />
                <button onClick={() => removeImage(i)} title="제거"
                  style={{ position: 'absolute', top: -6, right: -6, width: 18, height: 18, borderRadius: 9, border: 'none', cursor: 'pointer', background: 'var(--error)', color: '#fff', fontSize: 11, lineHeight: '18px', padding: 0 }}>✕</button>
              </div>
            ))}
            {uploading && <span style={{ fontSize: 12, color: 'var(--txt-muted)' }}>이미지 업로드 중…</span>}
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <button onClick={analyze} disabled={analyzing || (!raw.trim() && images.length === 0)} className="dash-btn-accent" style={{ padding: '7px 16px', fontSize: 13, opacity: analyzing || (!raw.trim() && images.length === 0) ? 0.5 : 1 }}>
            {analyzing ? '분석 중…' : '🔎 분석·정리'}
          </button>
          <label style={{ ...SMALL_BTN, display: 'inline-block', padding: '6px 12px', fontSize: 12 }}>
            🖼 이미지 추가
            <input type="file" accept="image/*" multiple style={{ display: 'none' }} onChange={(e) => { if (e.target.files) uploadFiles(Array.from(e.target.files)); e.target.value = '' }} />
          </label>
          <button onClick={() => setShowHistory((v) => !v)} style={{ ...SMALL_BTN, padding: '6px 12px', fontSize: 12 }}>📜 반영 이력 {revisions.length > 0 && `(${revisions.length})`}</button>
          {drafts && <span style={{ fontSize: 12, color: 'var(--txt-muted)' }}>{drafts.length}개 항목으로 분류됨 — 확인/수정 후 저장</span>}
        </div>
      </div>

      {/* 분석 진행률 — 경과시간 기반 추정 진행바. 다른 탭 갔다 와도 유지(Context). */}
      {analyzing && (() => {
        const est = 45  // 평균 소요(초) 추정
        const pct = Math.min(96, Math.round((elapsed / est) * 100))
        return (
          <div style={{ padding: '12px 16px', marginBottom: 14, background: 'var(--bg-card)', border: '1px solid var(--accent)', borderRadius: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
              <span className="maestro-spinner" style={{ width: 20, height: 20, borderWidth: 3 }} />
              <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--txt)' }}>🔎 분석 중… {pct}%</span>
              <span style={{ fontSize: 11.5, color: 'var(--txt-muted)', marginLeft: 'auto', fontVariantNumeric: 'tabular-nums' }}>
                {elapsed.toFixed(0)}초 경과 · 예상 ~{est}초 · 다른 탭 가도 유지
              </span>
            </div>
            <div style={{ height: 7, borderRadius: 4, background: 'var(--bg-surface)', overflow: 'hidden' }}>
              <div style={{ width: `${pct}%`, height: '100%', background: 'linear-gradient(90deg, var(--accent), var(--accent-p))', transition: 'width 0.3s ease' }} />
            </div>
          </div>
        )
      })()}

      {err && <div style={{ padding: '10px 14px', background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)', borderRadius: 8, fontSize: 12, color: 'var(--error)', marginBottom: 14 }}>{err}</div>}

      {/* 분석 미리보기 */}
      {drafts && (
        <div style={{ background: 'var(--bg-card)', border: '1px solid var(--accent)', borderRadius: 12, padding: '14px 16px', marginBottom: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--txt)' }}>📋 분석 미리보기 <span style={{ fontSize: 11, color: 'var(--txt-dim)', fontWeight: 400 }}>· 분류가 틀리면 고치고 저장하세요</span></div>
          {draftSummary && drafts.length > 0 && (
            <div style={{ fontSize: 11.5, color: 'var(--txt-muted)', background: 'var(--bg-surface)', borderRadius: 8, padding: '8px 10px', lineHeight: 1.6 }}>
              <b>반영 대상</b> · {Object.entries(draftSummary.byKind).map(([k, n]) => `${KINDS[k] ?? k} ${n}`).join(' · ')}
              {draftSummary.addTo.length > 0 && <> · 기존 챕터에 추가: <b style={{ color: '#60a5fa' }}>{draftSummary.addTo.join(', ')}</b></>}
              {draftSummary.fresh.length > 0 && <> · 신규: <b>{draftSummary.fresh.join(', ')}</b></>}
            </div>
          )}
          {drafts.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>표시할 항목이 없습니다.</div>
          ) : drafts.map((d, i) => <DraftCard key={i} d={d} onChange={(p) => patchDraft(i, p)} onRemove={() => removeDraft(i)} />)}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button onClick={saveDrafts} disabled={saving || drafts.length === 0} className="dash-btn-accent" style={{ padding: '7px 18px', fontSize: 13 }}>{saving ? '저장 중…' : '📖 책에 저장'}</button>
            <button onClick={clearDrafts} style={SMALL_BTN}>취소</button>
            <span style={{ fontSize: 11, color: 'var(--txt-dim)' }}>→ 통합 책에 저장 (모든 입력 탭이 한 책으로 합쳐짐)</span>
          </div>
        </div>
      )}

      {/* 검색·필터 */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 14 }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') load() }} placeholder="🔎 검색(제목·내용·태그)" style={{ ...INPUT, width: 220 }} />
        <select value={kindFilter} onChange={(e) => setKindFilter(e.target.value)} style={{ ...INPUT, width: 130 }}>
          <option value="">전체 종류</option>{Object.entries(KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <button onClick={load} style={SMALL_BTN}>적용</button>
        <button onClick={exportMd} style={{ ...SMALL_BTN, marginLeft: 'auto' }} title="마크다운으로 내보내기">⬇ 내보내기</button>
      </div>

      {/* 반영 이력 (Git식 커밋/원복) */}
      {showHistory && (
        <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 16px', marginBottom: 14 }}>
          <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--txt)', marginBottom: 10 }}>📜 반영 이력 <span style={{ fontSize: 11, color: 'var(--txt-muted)', fontWeight: 400 }}>· 저장(커밋) 단위로 원복(삭제) 가능</span></div>
          {revisions.length === 0 ? <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>아직 반영 이력이 없습니다.</div> : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {revisions.map((r) => (
                <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 10px', borderRadius: 6, background: 'var(--bg-surface)', opacity: r.status === 'reverted' ? 0.55 : 1 }}>
                  <span style={{ fontSize: 11, color: 'var(--txt-dim)', minWidth: 110 }}>{new Date(r.created_at * 1000).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
                  <span style={{ flex: 1, fontSize: 12.5, color: 'var(--txt)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.titles || '(제목 없음)'}</span>
                  <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>{r.status === 'reverted' ? '원복됨' : `${r.live_count}건`}</span>
                  {r.status !== 'reverted' && r.live_count > 0 && <button onClick={() => revert(r.id)} style={{ ...SMALL_BTN, color: 'var(--error)' }}>↩ 원복</button>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {loading ? <LoadingOverlay label="메모리북을 불러오는 중…" /> : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* 캘린더 — 일정/주/년 전환 */}
          <StudyCalendar events={events} />

          {/* 종목/섹터 챕터 — 검색 + 클릭 시 기업 종합 팝업 */}
          {chapters.length > 0 && (() => {
            const qq = companyQ.trim().toLowerCase()
            const matchTicker = (t: { ticker: string; list: StudyEntry[] }) => {
              if (!qq) return true
              const name = (t.list[0]?.ticker_name || t.ticker).toLowerCase()
              return name.includes(qq) || t.ticker.toLowerCase().includes(qq)
            }
            const openCompany = (t: { ticker: string; list: StudyEntry[] }) => setPopup({
              ticker: t.ticker,
              name: t.list[0]?.ticker_name || t.ticker,
              market: t.list[0]?.ticker_market || '',
              entries: entries.filter((e) => e.ticker === t.ticker && e.kind !== 'event'),
            })
            return (
              <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '11px 16px', background: 'var(--bg-surface)', borderBottom: '1px solid var(--border)' }}>
                  <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--txt)' }}>🏢 기업</span>
                  <input value={companyQ} onChange={(e) => setCompanyQ(e.target.value)} placeholder="기업 검색 (이름/코드)"
                    style={{ marginLeft: 'auto', width: 200, padding: '5px 10px', fontSize: 12, background: 'var(--bg-card)', color: 'var(--txt)', border: '1px solid var(--border)', borderRadius: 7 }} />
                </div>
                <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {chapters.map((c) => {
                    const tickers = c.tickers.filter(matchTicker)
                    if (tickers.length === 0) return null
                    const secOpen = !!qq || openChap.has(c.sector)  // 검색 중이면 자동 펼침
                    return (
                      <div key={c.sector}>
                        <button onClick={() => toggleChap(c.sector)} style={{ width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: 8, padding: '6px 4px', background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--txt)' }}>
                          <span style={{ fontSize: 12, color: 'var(--txt-dim)' }}>{secOpen ? '▾' : '▸'}</span>
                          <span style={{ fontSize: 13, fontWeight: 800 }}>🏭 {c.sector}</span>
                          <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>· {tickers.length}종목</span>
                        </button>
                        {secOpen && (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, padding: '4px 4px 8px 20px' }}>
                            {tickers.map((t) => (
                              <button key={`${c.sector}/${t.ticker}`} onClick={() => openCompany(t)}
                                style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '8px 12px', borderRadius: 9, border: '1px solid var(--border)', background: 'var(--bg-surface)', cursor: 'pointer', color: 'var(--txt)' }}>
                                {t.list[0]?.ticker_market && <span style={{ fontSize: 9.5, fontWeight: 700, padding: '1px 5px', borderRadius: 999, background: t.list[0].ticker_market === 'KR' ? 'rgba(34,197,94,0.16)' : 'rgba(96,165,250,0.16)', color: t.list[0].ticker_market === 'KR' ? '#22c55e' : '#60a5fa' }}>{t.list[0].ticker_market === 'KR' ? '국장' : '미장'}</span>}
                                <span style={{ fontSize: 13, fontWeight: 700 }}>{t.list[0]?.ticker_name || t.ticker}</span>
                                <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>{t.list.length}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })()}

          {/* 아이디어/개념 */}
          {concepts.length > 0 && (
            <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
              <div style={{ padding: '11px 16px', background: 'var(--bg-surface)', fontSize: 14, fontWeight: 800, color: 'var(--txt)', borderBottom: '1px solid var(--border)' }}>💡 아이디어 / 개념</div>
              <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {concepts.map((e) => <EntryCard key={e.id} e={e} onReload={load} />)}
              </div>
            </div>
          )}

          {chapters.length === 0 && concepts.length === 0 && events.length === 0 && (
            <div style={{ padding: '48px 0', textAlign: 'center', color: 'var(--txt-muted)', fontSize: 13, background: 'var(--bg-card)', border: '1px dashed var(--border)', borderRadius: 12 }}>
              아직 쌓인 정보가 없습니다. 위에 생각/정보를 적고 <b>🔎 분석·정리</b> → <b>📖 책에 저장</b>으로 첫 지식을 쌓아보세요.
            </div>
          )}
        </div>
      )}

      {popup && <CompanyPopup ticker={popup.ticker} name={popup.name} market={popup.market} entries={popup.entries} onClose={() => setPopup(null)} />}
    </div>
  )
}
