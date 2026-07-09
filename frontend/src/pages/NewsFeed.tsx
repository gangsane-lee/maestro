import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type FeedKeyword, type NewsItem } from '../api/client'
import LoadingOverlay from '../components/LoadingOverlay'
import { isMobileNow } from '../lib/useIsMobile'

// 구글 뉴스 카테고리 피드 — '주요'는 내 보유종목·등록 키워드 기반 개인화.
// 커스텀 키워드 카테고리(기본 AI·반도체)는 ADMIN → 뉴스룸 키워드에서 편집.
const CATS = [
  { k: 'breaking', label: '속보' },
  { k: 'related', label: '주요' },
  { k: 'economy', label: '경제' },
  { k: 'realestate', label: '부동산' },
  { k: 'society', label: '사회' },
  { k: 'world', label: '세계' },
] as const

// 기사 링크 열기 — 데스크톱(Edge 앱)은 백엔드가 PC의 Chrome을 실행하지만,
// 모바일(Tailscale 원격)에서 그 방식은 '서버 PC'의 브라우저를 여는 것이라
// 폰에서는 아무 일도 안 일어난다 → 모바일은 새 탭으로 직접 연다.
function openArticle(e: React.MouseEvent, url: string) {
  e.preventDefault()
  if (isMobileNow()) {
    window.open(url, '_blank', 'noopener')
    return
  }
  api.openExternal(url).catch(() => window.open(url, '_blank', 'noopener'))
}

const PER_PAGE = 20  // 항목당 2페이지 × 20건 (피드 limit 40)

const REFRESH_MS = 30 * 60 * 1000  // 30분

function timeAgo(ts?: number): string {
  if (!ts) return ''
  const sec = Date.now() / 1000 - ts
  if (sec < 0) return '방금'
  if (sec < 3600) return `${Math.max(1, Math.floor(sec / 60))}분 전`
  if (sec < 86400) return `${Math.floor(sec / 3600)}시간 전`
  return `${Math.floor(sec / 86400)}일 전`
}

function hhmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export default function NewsFeed() {
  const [cat, setCat] = useState<string>('related')
  const [items, setItems] = useState<NewsItem[]>([])
  const [tags, setTags] = useState<string[]>([])
  const [activeTag, setActiveTag] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null)
  const [page, setPage] = useState(1)
  const [customCats, setCustomCats] = useState<FeedKeyword[]>([])
  const catRef = useRef(cat)
  catRef.current = cat

  // 커스텀 키워드 카테고리 (ADMIN 편집) — 1회 로드
  useEffect(() => {
    api.getFeedKeywords().then((r) => setCustomCats(r.items)).catch(() => {})
  }, [])

  const load = useCallback((c: string, force = false) => {
    setLoading(true)
    api.getNewsFeed(c, force)
      .then((d) => {
        setItems(d.items)
        setTags(d.tags ?? [])
        setError(null)
        setUpdatedAt(new Date())
      })
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false))
  }, [])

  // 카테고리 전환 시 로드(캐시 허용) + 태그 필터·페이지 초기화
  useEffect(() => { setActiveTag(null); setPage(1); load(cat) }, [cat, load])
  // 태그 필터 변경 시에도 1페이지부터
  useEffect(() => { setPage(1) }, [activeTag])

  // 정각/30분에 맞춰 백그라운드 자동 수집(현 시점 강제 재수집, 숨김 중엔 생략)
  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout>
    let interval: ReturnType<typeof setInterval>
    const tick = () => { if (!document.hidden) load(catRef.current, true) }
    const now = new Date()
    const minsToNext = (now.getMinutes() < 30 ? 30 : 60) - now.getMinutes()
    const msToNext = (minsToNext * 60 - now.getSeconds()) * 1000
    timeout = setTimeout(() => {
      tick()
      interval = setInterval(tick, REFRESH_MS)
    }, msToNext)
    const onVisible = () => { if (!document.hidden) load(catRef.current) }
    document.addEventListener('visibilitychange', onVisible)
    return () => { clearTimeout(timeout); clearInterval(interval); document.removeEventListener('visibilitychange', onVisible) }
  }, [load])

  const isRelated = cat === 'related'
  const shown = (isRelated && activeTag)
    ? items.filter((it) => (it.tags ?? []).includes(activeTag))
    : items

  // 페이지네이션 — 항목당 최대 2페이지(20건×2)
  const totalPages = Math.max(1, Math.min(2, Math.ceil(shown.length / PER_PAGE)))
  const safePage = Math.min(page, totalPages)
  const pageItems = shown.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE)
  const pager = totalPages > 1 && (
    <div style={{ display: 'flex', justifyContent: 'center', gap: 6, marginTop: 12 }}>
      {Array.from({ length: totalPages }, (_, i) => i + 1).map((p) => (
        <button key={p} onClick={() => setPage(p)}
          style={{ minWidth: 34, padding: '6px 0', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', borderRadius: 8,
            border: `1px solid ${safePage === p ? 'transparent' : 'var(--border)'}`,
            background: safePage === p ? 'linear-gradient(135deg, var(--accent), var(--accent-p))' : 'var(--bg-card)',
            color: safePage === p ? '#fff' : 'var(--txt-muted)' }}>
          {p}
        </button>
      ))}
    </div>
  )

  const refreshing = loading && items.length > 0  // 갱신 중(기존 뉴스 있음) → 블락 처리
  const listContent = shown.length === 0 ? (
    <div style={{ padding: '48px 0', textAlign: 'center', color: 'var(--txt-muted)', fontSize: 13 }}>
      {isRelated ? '보유 종목·등록 키워드 관련 뉴스가 없습니다. 뉴스 브리핑에서 키워드를 추가하거나 증권에 종목을 등록하세요.' : '표시할 뉴스가 없습니다.'}
    </div>
  ) : (
    <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
      {pageItems.map((it, i) => (
        <a key={`${it.link}__${i}`} href={it.link} onClick={(e) => openArticle(e, it.link)}
          style={{ display: 'block', padding: '12px 16px', borderTop: i === 0 ? 'none' : '1px solid var(--border)', textDecoration: 'none', cursor: 'pointer', background: it.urgent ? 'rgba(239,68,68,0.05)' : undefined }}>
          <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--txt)', lineHeight: 1.45 }}>
            {it.urgent && <span style={{ fontSize: 10, fontWeight: 800, color: '#fff', background: '#ef4444', borderRadius: 5, padding: '1px 6px', marginRight: 6 }}>🚨 긴급</span>}
            {it.mine && <span style={{ fontSize: 10, fontWeight: 800, color: '#fff', background: 'var(--accent)', borderRadius: 5, padding: '1px 6px', marginRight: 6 }}>⭐ 내 종목</span>}
            {it.title}
          </div>
          <div style={{ fontSize: 11, color: 'var(--txt-muted)', marginTop: 4, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {it.source && <span>{it.source}</span>}
            {it.published_ts ? <span>· {timeAgo(it.published_ts)}</span> : null}
            {isRelated && (it.tags ?? []).map((t) => (
              <span key={t} style={{ fontSize: 10, color: 'var(--accent-p)', background: 'rgba(99,102,241,0.10)', borderRadius: 999, padding: '1px 7px' }}>#{t}</span>
            ))}
          </div>
        </a>
      ))}
    </div>
  )
  // 갱신 중엔 기존 뉴스를 블러로 뒤를 블락하고 통일 로딩 오버레이 표시. 초기 로딩도 동일 컴포넌트.
  const list = refreshing ? (
    <div style={{ position: 'relative' }}>
      <div aria-hidden>{listContent}</div>
      <LoadingOverlay overlay label="최신 뉴스 수집 중…" delayMs={0} />
    </div>
  ) : loading ? (
    <LoadingOverlay label="뉴스를 불러오는 중…" cover={false} />
  ) : listContent

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div className="page-title" style={{ marginBottom: 0 }}>📰 뉴스룸</div>
        {updatedAt && <span style={{ fontSize: 11, color: 'var(--txt-dim)' }}>최근 갱신 {hhmm(updatedAt)} · 30분마다 자동</span>}
        <button onClick={() => load(cat, true)} disabled={loading}
          title="지금 시점으로 최신 뉴스를 다시 수집합니다 (다른 탭에 가도 백그라운드로 계속 수집)"
          style={{ marginLeft: 'auto', padding: '7px 16px', fontSize: 12, fontWeight: 700, cursor: 'pointer', borderRadius: 8,
            background: 'linear-gradient(135deg, var(--accent), var(--accent-p))', color: '#fff', border: 'none', opacity: loading ? 0.6 : 1 }}>
          {loading ? '수집 중…' : '🔄 최신 뉴스 수집'}
        </button>
      </div>
      <div style={{ fontSize: 12, color: 'var(--txt-muted)', margin: '8px 0 16px', lineHeight: 1.6 }}>
        Google 뉴스 카테고리별 주요 기사입니다. <b>주요</b>는 보유 종목과 뉴스 브리핑에 등록한 키워드를 기준으로 모으며, 우측 해시태그로 종목·키워드별 필터링할 수 있습니다.
      </div>

      {/* 카테고리 탭 — sticky: 스크롤을 내려도 상단에 고정 */}
      <div style={{
        position: 'sticky', top: 0, zIndex: 30,
        display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16,
        padding: '10px 12px', borderRadius: 12,
        background: 'color-mix(in srgb, var(--bg-base) 88%, transparent)',
        backdropFilter: 'blur(10px)', WebkitBackdropFilter: 'blur(10px)',
        border: '1px solid var(--border)',
      }}>
        {[...CATS.map((c) => ({ k: c.k as string, label: c.label as string })),
          ...customCats.map((c) => ({ k: c.key, label: c.label }))].map((c) => (
          <button key={c.k} onClick={() => setCat(c.k)}
            style={{ padding: '6px 16px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', borderRadius: 999,
              border: `1px solid ${cat === c.k ? 'transparent' : 'var(--border)'}`,
              background: cat === c.k ? 'linear-gradient(135deg, var(--accent), var(--accent-p))' : 'var(--bg-card)',
              color: cat === c.k ? '#fff' : 'var(--txt-muted)' }}>
            {c.label}
          </button>
        ))}
      </div>

      {error && (
        <div style={{ color: 'var(--error)', fontSize: 13, marginBottom: 16, padding: '10px 14px', background: 'rgba(239,68,68,0.08)', borderRadius: 8, border: '1px solid rgba(239,68,68,0.2)' }}>
          {error}
        </div>
      )}

      {/* 관련 탭 + 해시태그 있으면 우측 필터 컬럼, 아니면 단일 리스트 */}
      {isRelated && tags.length > 0 ? (
        <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 420px', minWidth: 300 }}>{list}{pager}</div>
          <div style={{ flex: '0 0 180px', minWidth: 160, background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '12px 14px' }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--txt-muted)', marginBottom: 10, textTransform: 'uppercase', letterSpacing: 0.6 }}>종목·키워드</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <button onClick={() => setActiveTag(null)}
                style={{ textAlign: 'left', padding: '6px 10px', fontSize: 12, fontWeight: 600, cursor: 'pointer', borderRadius: 8,
                  border: `1px solid ${activeTag === null ? 'transparent' : 'var(--border)'}`,
                  background: activeTag === null ? 'linear-gradient(135deg, var(--accent), var(--accent-p))' : 'var(--bg-surface)',
                  color: activeTag === null ? '#fff' : 'var(--txt-muted)' }}>
                # 전체 ({items.length})
              </button>
              {tags.map((t) => {
                const n = items.filter((it) => (it.tags ?? []).includes(t)).length
                const on = activeTag === t
                return (
                  <button key={t} onClick={() => setActiveTag(on ? null : t)}
                    style={{ textAlign: 'left', padding: '6px 10px', fontSize: 12, fontWeight: 600, cursor: 'pointer', borderRadius: 8,
                      border: `1px solid ${on ? 'transparent' : 'var(--border)'}`,
                      background: on ? 'linear-gradient(135deg, var(--accent), var(--accent-p))' : 'var(--bg-surface)',
                      color: on ? '#fff' : 'var(--txt)' }}>
                    #{t} <span style={{ color: on ? 'rgba(255,255,255,0.8)' : 'var(--txt-dim)', fontWeight: 400 }}>({n})</span>
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      ) : <>{list}{pager}</>}
    </div>
  )
}
