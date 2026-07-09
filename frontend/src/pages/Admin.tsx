import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent } from 'react'
import { api, type AgentInfo, type AgentOverride, type FeedKeyword, type User, type NewsBot } from '../api/client'
import {
  NAV_MASTER, loadNavConfig, orderedMaster, saveNavConfig, type NavItem,
} from '../lib/navConfig'
import { STORAGE_KEYS, getJSON, setJSON } from '../lib/storage'
import { USERS_CHANGED_EVENT } from '../components/UserMenu'

// ADMIN — 서브탭: 탭 관리 · 에이전트 · 증권 데이터 · 알림 · 뉴스 봇 · 유저 관리.
// 접근 제어는 계정 권한(is_admin 로그인)으로 대체 — 구 비밀번호 잠금(adminVerify)은 제거됨.

const DOMAIN_KO: Record<string, string> = { general: '일반', dev: '코딩', invest: '주식', wealth: '자산관리' }
const MODEL_OPTS = [
  { v: '', label: '자동 (기본 Opus 4.8)' },
  { v: 'claude-opus-4-8', label: 'Opus 4.8' },
  { v: 'claude-sonnet-4-6', label: 'Sonnet 4.6' },
  { v: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5' },
]
function modelShort(m: string): string {
  if (!m) return '자동'
  if (m.includes('opus')) return 'opus'
  if (m.includes('sonnet')) return 'sonnet'
  if (m.includes('haiku')) return 'haiku'
  return m.replace('claude-', '')
}
type SubTab = 'nav' | 'agents' | 'data' | 'notifications' | 'bots' | 'newsroom' | 'users'

export default function Admin() {
  const [sub, setSub] = useState<SubTab>('nav')

  const tabs: { k: SubTab; label: string }[] = [
    { k: 'nav', label: '🗂 탭 관리' },
    { k: 'agents', label: '🤖 에이전트' },
    { k: 'data', label: '📈 증권 데이터' },
    { k: 'notifications', label: '🔔 알림 설정' },
    { k: 'bots', label: '📰 뉴스 봇' },
    { k: 'newsroom', label: '🏷 뉴스룸 키워드' },
    { k: 'users', label: '👤 유저 관리' },
  ]

  return (
    <div>
      <div className="page-title">ADMIN</div>
      {/* 서브탭 바 (증권 탭과 동일 스타일) */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 18 }}>
        {tabs.map(({ k, label }) => (
          <button key={k} onClick={() => setSub(k)}
            style={{ padding: '8px 18px', fontSize: 13, fontWeight: 700, cursor: 'pointer', borderRadius: 10,
              border: `1px solid ${sub === k ? 'transparent' : 'var(--border)'}`,
              background: sub === k ? 'linear-gradient(135deg, var(--accent), var(--accent-p))' : 'var(--bg-card)',
              color: sub === k ? '#fff' : 'var(--txt-muted)' }}>
            {label}
          </button>
        ))}
      </div>

      {/* 서브탭 콘텐츠 — key 리마운트로 전환 애니메이션(.tab-anim) 재생 */}
      <div key={sub} className="tab-anim">
        {sub === 'nav' && <NavManager />}
        {sub === 'agents' && <AgentSettings />}
        {sub === 'data' && <SnapshotSettings />}
        {sub === 'notifications' && <NotificationSettings />}
        {sub === 'bots' && <BotManager />}
        {sub === 'newsroom' && <NewsroomKeywords />}
        {sub === 'users' && <UserManager />}
      </div>
    </div>
  )
}

// ── 알림 설정 — 작업 카테고리별 on/off ──────────────────────────────────────────
function NotificationSettings() {
  const [cats, setCats] = useState<{ key: string; label: string; desc: string; enabled: boolean }[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    api.getNotifySettings().then((r) => setCats(r.categories)).catch(() => {}).finally(() => setLoading(false))
  }, [])

  const toggle = async (key: string, enabled: boolean) => {
    setCats((p) => p.map((c) => (c.key === key ? { ...c, enabled } : c)))
    try { await api.setNotifySetting(key, enabled) } catch { api.getNotifySettings().then((r) => setCats(r.categories)).catch(() => {}) }
  }

  return (
    <div className="section-card" style={{ maxWidth: 560 }}>
      <h3 style={{ marginTop: 0 }}>🔔 알림 설정</h3>
      <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginBottom: 14 }}>
        작업별 알림(히스토리 알림함 + 텔레그램)을 켜고 끕니다. 끄면 해당 작업의 알림이 기록되지 않습니다.
      </div>
      {loading ? <div style={{ fontSize: 13, color: 'var(--txt-muted)' }}>불러오는 중…</div> : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {cats.map((c) => (
            <label key={c.key} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '11px 14px', borderRadius: 9, background: 'var(--bg-surface)', cursor: 'pointer' }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--txt)' }}>{c.label}</div>
                <div style={{ fontSize: 11.5, color: 'var(--txt-muted)', marginTop: 2 }}>{c.desc}</div>
              </div>
              <input type="checkbox" checked={c.enabled} onChange={(e) => toggle(c.key, e.target.checked)}
                style={{ width: 18, height: 18, cursor: 'pointer', accentColor: 'var(--accent)' }} />
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

const INPUT: CSSProperties = {
  background: 'var(--bg-surface)', color: 'var(--txt)',
  border: '1px solid var(--border)', borderRadius: 8, padding: '9px 12px', fontSize: 13, width: 260,
}

// ── 사용자 관리 — ID/비밀번호/ADMIN/비고/활성화 CRUD (기본 sa 계정 고정) ─────────
function UserManager() {
  const [users, setUsers] = useState<User[]>([])
  const [editId, setEditId] = useState<number | 'new' | null>(null)
  const [draft, setDraft] = useState<{ username: string; password: string; nickname: string; is_admin: boolean; note: string; active: boolean }>(
    { username: '', password: '', nickname: '', is_admin: false, note: '', active: true })
  const [err, setErr] = useState<string | null>(null)

  const load = useCallback(() => { api.listUsers().then((r) => setUsers(r.items)).catch((e) => setErr(String(e))) }, [])
  // 헤더 계정 메뉴에서 닉네임/비밀번호 변경 시(USERS_CHANGED_EVENT) 그리드 실시간 동기화
  useEffect(() => {
    load()
    window.addEventListener(USERS_CHANGED_EVENT, load)
    return () => window.removeEventListener(USERS_CHANGED_EVENT, load)
  }, [load])

  const startNew = () => { setEditId('new'); setDraft({ username: '', password: '', nickname: '', is_admin: false, note: '', active: true }); setErr(null) }
  const startEdit = (u: User) => { setEditId(u.id); setDraft({ username: u.username, password: u.password, nickname: u.nickname || '', is_admin: u.is_admin, note: u.note, active: u.active }); setErr(null) }
  const cancel = () => { setEditId(null); setErr(null) }

  const save = async () => {
    if (!draft.username.trim() || !draft.password) { setErr('ID와 비밀번호는 필수입니다'); return }
    if (!window.confirm('저장하시겠습니까?')) return
    const body = { ...draft, username: draft.username.trim(), note: draft.note.trim() }
    try {
      if (editId === 'new') await api.createUser(body)
      else if (typeof editId === 'number') await api.updateUser(editId, body)
      setEditId(null); load()
    } catch (e) { setErr(String(e).replace(/^Error:\s*/, '')) }
  }
  const remove = async (u: User) => {
    if (!window.confirm(`'${u.username}' 사용자를 삭제하시겠습니까?`)) return
    try { await api.deleteUser(u.id); load() } catch (e) { setErr(String(e).replace(/^Error:\s*/, '')) }
  }
  const onKey = (e: React.KeyboardEvent) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') cancel() }

  const th: CSSProperties = { textAlign: 'left', fontSize: 11, fontWeight: 700, color: 'var(--txt-muted)', textTransform: 'uppercase', letterSpacing: 0.5, padding: '8px 10px', borderBottom: '1px solid var(--border)' }
  const td: CSSProperties = { padding: '8px 10px', fontSize: 13, color: 'var(--txt)', borderBottom: '1px solid var(--border)', verticalAlign: 'middle' }
  const cell: CSSProperties = { ...INPUT, width: '100%', padding: '6px 9px', fontSize: 12.5 }
  const yn = (v: boolean) => (
    <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 9px', borderRadius: 999,
      background: v ? 'rgba(16,185,129,0.12)' : 'rgba(148,163,184,0.12)', color: v ? 'var(--success)' : 'var(--txt-dim)' }}>
      {v ? 'Y' : 'N'}
    </span>
  )

  const editRow = (idForKey: string) => (
    <tr key={idForKey} style={{ background: 'var(--surface-hover)' }}>
      <td style={td}><input autoFocus style={cell} value={draft.username} placeholder="ID" onChange={(e) => setDraft((d) => ({ ...d, username: e.target.value }))} onKeyDown={onKey} /></td>
      <td style={td}><input style={cell} value={draft.password} placeholder="비밀번호" onChange={(e) => setDraft((d) => ({ ...d, password: e.target.value }))} onKeyDown={onKey} /></td>
      <td style={td}><input style={cell} value={draft.nickname} placeholder="닉네임" maxLength={20} onChange={(e) => setDraft((d) => ({ ...d, nickname: e.target.value }))} onKeyDown={onKey} /></td>
      <td style={{ ...td, textAlign: 'center' }}><input type="checkbox" checked={draft.is_admin} onChange={(e) => setDraft((d) => ({ ...d, is_admin: e.target.checked }))} style={{ width: 17, height: 17, cursor: 'pointer', accentColor: 'var(--accent)' }} /></td>
      <td style={td}><input style={cell} value={draft.note} placeholder="비고" onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))} onKeyDown={onKey} /></td>
      <td style={{ ...td, textAlign: 'center' }}><input type="checkbox" checked={draft.active} onChange={(e) => setDraft((d) => ({ ...d, active: e.target.checked }))} style={{ width: 17, height: 17, cursor: 'pointer', accentColor: 'var(--accent)' }} /></td>
      <td style={{ ...td, whiteSpace: 'nowrap' }}>
        <button className="dash-btn-accent" style={{ padding: '5px 12px', fontSize: 12 }} onClick={save}>저장</button>
        <button style={{ ...miniBtn, marginLeft: 6 }} onClick={cancel}>취소</button>
      </td>
    </tr>
  )

  return (
    <div className="section-card" style={{ maxWidth: 860 }}>
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: 8 }}>
        <h3 style={{ margin: 0 }}>사용자 관리</h3>
        <button className="dash-btn-accent" style={{ marginLeft: 'auto', padding: '6px 14px', fontSize: 12 }} onClick={startNew} disabled={editId === 'new'}>＋ 사용자 추가</button>
      </div>
      <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginBottom: 14, lineHeight: 1.6 }}>
        로그인에 사용되는 계정을 관리합니다. 편집 후 Enter 또는 저장을 누르면 확인 후 반영됩니다.
        기본 관리자 계정(sa)은 수정·삭제할 수 없습니다.<br />
        <b>ADMIN 체크</b> = 전체 탭 + ADMIN 접근. 미체크 계정은 <b>대시보드 · 뉴스룸 · 경제 캘린더</b>만 사용할 수 있습니다.
        (권한 변경은 해당 계정이 다시 로그인할 때 적용)
      </div>
      {err && <div style={{ fontSize: 12, color: 'var(--error)', marginBottom: 10, padding: '6px 10px', borderRadius: 6, background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.25)' }}>{err}</div>}
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 640 }}>
          <thead>
            <tr>
              <th style={th}>ID</th>
              <th style={th}>비밀번호</th>
              <th style={th}>닉네임</th>
              <th style={{ ...th, textAlign: 'center' }}>ADMIN</th>
              <th style={th}>비고</th>
              <th style={{ ...th, textAlign: 'center' }}>활성화</th>
              <th style={th}>관리</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              editId === u.id ? editRow(`edit-${u.id}`) : (
                <tr key={u.id}>
                  <td style={td}>{u.username}{u.fixed && <span style={{ fontSize: 10, color: 'var(--txt-dim)', marginLeft: 6 }}>고정</span>}</td>
                  <td style={{ ...td, color: 'var(--txt-muted)', fontVariantNumeric: 'tabular-nums' }}>{u.password}</td>
                  <td style={{ ...td, color: 'var(--txt)' }}>{u.nickname || '—'}</td>
                  <td style={{ ...td, textAlign: 'center' }}>{yn(u.is_admin)}</td>
                  <td style={{ ...td, color: 'var(--txt-muted)' }}>{u.note || '—'}</td>
                  <td style={{ ...td, textAlign: 'center' }}>{yn(u.active)}</td>
                  <td style={{ ...td, whiteSpace: 'nowrap' }}>
                    {u.fixed ? (
                      <span style={{ fontSize: 11, color: 'var(--txt-dim)' }}>변경 불가</span>
                    ) : (
                      <>
                        <button style={miniBtn} onClick={() => startEdit(u)}>✏️ 수정</button>
                        <button style={{ ...miniBtn, marginLeft: 6, color: 'var(--error)' }} onClick={() => remove(u)}>🗑 삭제</button>
                      </>
                    )}
                  </td>
                </tr>
              )
            ))}
            {editId === 'new' && editRow('new')}
          </tbody>
        </table>
      </div>
    </div>
  )
}
const miniBtn: CSSProperties = {
  fontSize: 11, padding: '4px 10px', borderRadius: 6, cursor: 'pointer',
  background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)',
}

// ── 뉴스 봇 관리 — 이름(SAN/RIM)/토큰/chat_id/활성/비고 CRUD + 테스트 전송 ───────
function maskToken(t: string): string {
  if (!t) return '—'
  return t.length <= 16 ? t : `${t.slice(0, 10)}…${t.slice(-4)}`
}

function BotManager() {
  const [bots, setBots] = useState<NewsBot[]>([])
  const [editId, setEditId] = useState<number | 'new' | null>(null)
  const [draft, setDraft] = useState<{ name: string; token: string; chat_id: string; note: string; enabled: boolean }>(
    { name: '', token: '', chat_id: '', note: '', enabled: true })
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [testing, setTesting] = useState<number | null>(null)

  const load = useCallback(() => { api.listNewsBots().then(setBots).catch((e) => setErr(String(e))) }, [])
  useEffect(() => { load() }, [load])

  const startNew = () => { setEditId('new'); setDraft({ name: '', token: '', chat_id: '', note: '', enabled: true }); setErr(null) }
  const startEdit = (b: NewsBot) => { setEditId(b.id); setDraft({ name: b.name, token: b.token, chat_id: b.chat_id, note: b.note, enabled: b.enabled }); setErr(null) }
  const cancel = () => { setEditId(null); setErr(null) }

  const save = async () => {
    if (!draft.name.trim() || !draft.token.trim()) { setErr('이름과 토큰은 필수입니다'); return }
    const body = { ...draft, name: draft.name.trim(), token: draft.token.trim(), chat_id: draft.chat_id.trim(), note: draft.note.trim() }
    try {
      if (editId === 'new') await api.createNewsBot(body)
      else if (typeof editId === 'number') await api.updateNewsBot(editId, body)
      setEditId(null); load()
    } catch (e) { setErr(String(e).replace(/^Error:\s*/, '')) }
  }
  const remove = async (b: NewsBot) => {
    if (!window.confirm(`'${b.name}' 봇을 삭제할까요? 이 봇을 선택한 키워드는 더 이상 이 봇으로 발송되지 않습니다.`)) return
    try { await api.deleteNewsBot(b.id); load() } catch (e) { setErr(String(e).replace(/^Error:\s*/, '')) }
  }
  const test = async (b: NewsBot) => {
    setTesting(b.id); setErr(null); setMsg(null)
    try { await api.testNewsBot(b.id); setMsg(`✓ [${b.name}] 테스트 메시지 전송 성공 — 텔레그램을 확인하세요`); setTimeout(() => setMsg(null), 3500) }
    catch (e) { setErr(`[${b.name}] ${String(e).replace(/^Error:\s*/, '')}`) }
    finally { setTesting(null) }
  }
  const toggleEnabled = async (b: NewsBot) => {
    try { await api.updateNewsBot(b.id, { enabled: !b.enabled }); load() } catch (e) { setErr(String(e).replace(/^Error:\s*/, '')) }
  }
  const onKey = (e: React.KeyboardEvent) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') cancel() }

  const th: CSSProperties = { textAlign: 'left', fontSize: 11, fontWeight: 700, color: 'var(--txt-muted)', textTransform: 'uppercase', letterSpacing: 0.5, padding: '8px 10px', borderBottom: '1px solid var(--border)' }
  const td: CSSProperties = { padding: '8px 10px', fontSize: 13, color: 'var(--txt)', borderBottom: '1px solid var(--border)', verticalAlign: 'middle' }
  const cell: CSSProperties = { ...INPUT, width: '100%', padding: '6px 9px', fontSize: 12.5 }
  const yn = (v: boolean) => (
    <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 9px', borderRadius: 999,
      background: v ? 'rgba(16,185,129,0.12)' : 'rgba(148,163,184,0.12)', color: v ? 'var(--success)' : 'var(--txt-dim)' }}>
      {v ? 'ON' : 'OFF'}
    </span>
  )

  const editRow = (idForKey: string) => (
    <tr key={idForKey} style={{ background: 'var(--surface-hover)' }}>
      <td style={td}><input autoFocus style={{ ...cell, width: 90 }} value={draft.name} placeholder="이름(SAN)" onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} onKeyDown={onKey} /></td>
      <td style={td}><input style={cell} value={draft.token} placeholder="봇 토큰" onChange={(e) => setDraft((d) => ({ ...d, token: e.target.value }))} onKeyDown={onKey} /></td>
      <td style={td}><input style={{ ...cell, width: 130 }} value={draft.chat_id} placeholder="chat_id(빈값=기본)" onChange={(e) => setDraft((d) => ({ ...d, chat_id: e.target.value }))} onKeyDown={onKey} /></td>
      <td style={{ ...td, textAlign: 'center' }}><input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft((d) => ({ ...d, enabled: e.target.checked }))} style={{ width: 17, height: 17, cursor: 'pointer', accentColor: 'var(--accent)' }} /></td>
      <td style={td}><input style={cell} value={draft.note} placeholder="비고" onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))} onKeyDown={onKey} /></td>
      <td style={{ ...td, whiteSpace: 'nowrap' }}>
        <button className="dash-btn-accent" style={{ padding: '5px 12px', fontSize: 12 }} onClick={save}>저장</button>
        <button style={{ ...miniBtn, marginLeft: 6 }} onClick={cancel}>취소</button>
      </td>
    </tr>
  )

  return (
    <div className="section-card" style={{ maxWidth: 980 }}>
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: 8 }}>
        <h3 style={{ margin: 0 }}>뉴스 봇 관리</h3>
        <button className="dash-btn-accent" style={{ marginLeft: 'auto', padding: '6px 14px', fontSize: 12 }} onClick={startNew} disabled={editId === 'new'}>＋ 봇 추가</button>
      </div>
      <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginBottom: 14, lineHeight: 1.6 }}>
        뉴스 브리핑을 보낼 텔레그램 봇을 관리합니다. 뉴스 브리핑 탭에서 키워드마다 어떤 봇으로 받을지 선택합니다.
        chat_id를 비우면 기본 수신 계정(허용 사용자)으로 발송합니다. 봇은 사용자가 먼저 <b>/start</b> 한 채팅에만
        보낼 수 있으니, 등록 후 <b>테스트</b>로 수신 가능 여부를 확인하세요.
      </div>
      {err && <div style={{ fontSize: 12, color: 'var(--error)', marginBottom: 10, padding: '6px 10px', borderRadius: 6, background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.25)' }}>{err}</div>}
      {msg && <div style={{ fontSize: 12, color: 'var(--success)', marginBottom: 10, padding: '6px 10px', borderRadius: 6, background: 'rgba(16,185,129,0.08)', border: '1px solid rgba(16,185,129,0.25)' }}>{msg}</div>}
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 760 }}>
          <thead>
            <tr>
              <th style={th}>이름</th>
              <th style={th}>토큰</th>
              <th style={th}>chat_id</th>
              <th style={{ ...th, textAlign: 'center' }}>활성</th>
              <th style={th}>비고</th>
              <th style={th}>관리</th>
            </tr>
          </thead>
          <tbody>
            {bots.map((b) => (
              editId === b.id ? editRow(`edit-${b.id}`) : (
                <tr key={b.id}>
                  <td style={{ ...td, fontWeight: 700 }}>{b.name}</td>
                  <td style={{ ...td, color: 'var(--txt-muted)', fontFamily: 'monospace', fontSize: 12 }} title={b.token}>{maskToken(b.token)}</td>
                  <td style={{ ...td, color: 'var(--txt-muted)', fontVariantNumeric: 'tabular-nums' }}>{b.chat_id || <span style={{ color: 'var(--txt-dim)' }}>기본</span>}</td>
                  <td style={{ ...td, textAlign: 'center', cursor: 'pointer' }} onClick={() => toggleEnabled(b)} title="클릭하여 활성/비활성">{yn(b.enabled)}</td>
                  <td style={{ ...td, color: 'var(--txt-muted)' }}>{b.note || '—'}</td>
                  <td style={{ ...td, whiteSpace: 'nowrap' }}>
                    <button style={miniBtn} onClick={() => test(b)} disabled={testing === b.id}>{testing === b.id ? '전송 중…' : '✈️ 테스트'}</button>
                    <button style={{ ...miniBtn, marginLeft: 6 }} onClick={() => startEdit(b)}>✏️ 수정</button>
                    <button style={{ ...miniBtn, marginLeft: 6, color: 'var(--error)' }} onClick={() => remove(b)}>🗑 삭제</button>
                  </td>
                </tr>
              )
            ))}
            {editId === 'new' && editRow('new')}
            {bots.length === 0 && editId !== 'new' && (
              <tr><td style={{ ...td, color: 'var(--txt-muted)', textAlign: 'center', padding: '20px' }} colSpan={6}>등록된 봇이 없습니다. ＋ 봇 추가로 등록하세요.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ── 자동 스냅샷 설정 — 증권/자산 각각 독립 (시각 + 주기) ─────────────────────────
function SnapshotConfigCard({ title, desc, get, set, hint }: {
  title: string; desc: string; hint: string
  get: () => Promise<{ snapshot_time: string; snapshot_every_days: number }>
  set: (t: string, e: number) => Promise<{ snapshot_time: string; snapshot_every_days: number }>
}) {
  const [time, setTime] = useState('00:00')
  const [every, setEvery] = useState(1)
  const [saved, setSaved] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    get().then((d) => { setTime(d.snapshot_time); setEvery(d.snapshot_every_days ?? 1) })
      .catch(() => {}).finally(() => setLoading(false))
  }, [get])
  const save = async () => {
    setErr(null)
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) { setErr('HH:MM(00:00~23:59) 형식으로 입력하세요'); return }
    if (!Number.isInteger(every) || every < 0 || every > 365) { setErr('주기는 0~365일 (0=자동 끔)'); return }
    try {
      const r = await set(time, every)
      setTime(r.snapshot_time); setEvery(r.snapshot_every_days); setSaved(true); setTimeout(() => setSaved(false), 1500)
    } catch (e) { setErr(String(e)) }
  }
  const everyLabel = every === 0 ? '자동 기록 꺼짐' : every === 1 ? '매일' : every === 7 ? '매주' : `${every}일마다`
  return (
    <div className="section-card" style={{ maxWidth: 560 }}>
      <h3 style={{ marginTop: 0 }}>{title}</h3>
      <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginBottom: 14, lineHeight: 1.6 }}>{desc}</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13, color: 'var(--txt)', fontWeight: 600 }}>주기</span>
        <select value={every} onChange={(e) => setEvery(Number(e.target.value))} style={{ ...INPUT, width: 130 }} disabled={loading}>
          <option value={1}>매일</option>
          <option value={2}>격일(2일)</option>
          <option value={7}>매주(7일)</option>
          <option value={30}>매월(30일)</option>
          <option value={0}>자동 끔</option>
        </select>
        <span style={{ fontSize: 13, color: 'var(--txt)', fontWeight: 600, marginLeft: 6 }}>시각</span>
        <input type="time" value={time} onChange={(e) => setTime(e.target.value)} style={{ ...INPUT, width: 130 }} disabled={loading || every === 0} />
        <button className="dash-btn-accent" onClick={save} disabled={loading}>{saved ? '✓ 저장됨' : '저장'}</button>
      </div>
      {err && <div style={{ marginTop: 10, fontSize: 12, color: 'var(--error)' }}>{err}</div>}
      <div style={{ marginTop: 12, fontSize: 11, color: 'var(--txt-dim)' }}>
        현재 설정: <b>{everyLabel}</b>{every > 0 && <> · {time}</>} · {hint}
      </div>
    </div>
  )
}

function SnapshotSettings() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <SnapshotConfigCard
        title="자동 스냅샷 · 증권"
        desc="설정 주기·시각마다 증권 기말자산·보유종목 스냅샷이 자동 기록됩니다. (증권 데이터 탭의 📸 스냅샷으로 즉시 기록도 가능)"
        hint="예: 15:40 → 국내장 마감 후 기록"
        get={api.getSnapshotConfig} set={api.setSnapshotConfig}
      />
      <SnapshotConfigCard
        title="자동 스냅샷 · 자산"
        desc="설정 주기·시각마다 자산 순자산·개별 항목 스냅샷이 자동 기록됩니다. (자산 현황의 📸 스냅샷으로 즉시 기록도 가능)"
        hint="예: 00:00 → 자정 기준 일별 순자산 누적"
        get={api.getNetworthSnapshotConfig} set={api.setNetworthSnapshotConfig}
      />
    </div>
  )
}

// ── 좌측 탭 순서·표시 관리 ────────────────────────────────────────────────────
// 순서 변경: 뉴스 브리핑 워치와 동일한 드래그(⠿ 핸들) + FLIP 애니메이션.
// 저장은 서버 API 대신 saveNavConfig(localStorage) — 좌측 네비에 즉시 반영.
const NAV_FLIP_MS = 180
const NAV_FLIP_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'

function NavManager() {
  const [items, setItems] = useState<NavItem[]>(() => orderedMaster())
  const [disabled, setDisabled] = useState<string[]>(() => loadNavConfig().disabled)
  const [dragId, setDragId] = useState<string | null>(null)
  const rowRefs = useRef(new Map<string, HTMLDivElement | null>())
  const firstRects = useRef(new Map<string, DOMRect>())

  const persist = (nextItems: NavItem[], nextDisabled: string[]) => {
    setItems(nextItems); setDisabled(nextDisabled)
    saveNavConfig({ order: nextItems.map((n) => n.id), disabled: nextDisabled })
  }
  const toggle = (id: string) =>
    persist(items, disabled.includes(id) ? disabled.filter((x) => x !== id) : [...disabled, id])
  const reset = () => { setItems(NAV_MASTER.slice()); setDisabled([]); saveNavConfig({ order: [], disabled: [] }) }

  // FLIP: 재배치 직전 위치(First)를 기록하고, 렌더 후(Last) 차이만큼 역변환→0 애니메이션
  const captureRects = () => {
    firstRects.current.clear()
    for (const [id, el] of rowRefs.current) {
      if (el) firstRects.current.set(id, el.getBoundingClientRect())
    }
  }
  useLayoutEffect(() => {
    if (firstRects.current.size === 0) return
    for (const [id, el] of rowRefs.current) {
      const first = firstRects.current.get(id)
      if (!el || !first) continue
      const dy = first.top - el.getBoundingClientRect().top
      if (dy) {
        el.animate(
          [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
          { duration: NAV_FLIP_MS, easing: NAV_FLIP_EASE },
        )
      }
    }
    firstRects.current.clear()
  }, [items])

  const onDragOverRow = (e: DragEvent, overId: string) => {
    e.preventDefault()
    if (!dragId || dragId === overId) return
    const from = items.findIndex((n) => n.id === dragId)
    const to = items.findIndex((n) => n.id === overId)
    if (from < 0 || to < 0) return
    captureRects()
    const next = [...items]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    setItems(next)  // 드래그 중엔 화면만 재배치 — 저장은 드롭 시점에 1회
  }
  const onDragEnd = () => {
    setDragId(null)
    persist(items, disabled)
  }

  return (
    <div className="section-card" style={{ maxWidth: 560 }}>
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: 8 }}>
        <h3 style={{ margin: 0 }}>좌측 탭 관리</h3>
        <button onClick={reset} style={{ ...miniBtn, marginLeft: 'auto' }}>기본값 복원</button>
      </div>
      <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginBottom: 12 }}>
        ⠿ 핸들을 잡고 끌어 순서를 바꾸고, 표시 여부를 정합니다. 대시보드·ADMIN은 항상 표시됩니다. 변경은 즉시 좌측에 반영됩니다.
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {items.map((n) => {
          const off = disabled.includes(n.id)
          const dragging = dragId === n.id
          return (
            <div key={n.id} ref={(el) => rowRefs.current.set(n.id, el)}
              onDragOver={(e) => onDragOverRow(e, n.id)}
              style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 10px',
                background: 'var(--bg-surface)', border: `1px solid ${dragging ? 'var(--accent)' : 'var(--border)'}`,
                borderRadius: 8, opacity: dragging ? 0.55 : 1 }}>
              <span draggable
                onDragStart={(e) => {
                  setDragId(n.id)
                  const row = rowRefs.current.get(n.id)
                  if (row) e.dataTransfer.setDragImage(row, 20, row.offsetHeight / 2)
                  e.dataTransfer.effectAllowed = 'move'
                }}
                onDragEnd={onDragEnd}
                title="끌어서 순서 변경"
                style={{ cursor: 'grab', color: 'var(--txt-dim)', fontSize: 14, lineHeight: 1, userSelect: 'none', padding: '2px 2px' }}>
                ⠿
              </span>
              <i className={`dx-icon-${n.icon}`} style={{ fontSize: 15, color: 'var(--txt-muted)', width: 18 }} />
              <span style={{ flex: 1, fontSize: 13, color: off ? 'var(--txt-dim)' : 'var(--txt)', textDecoration: off ? 'line-through' : 'none' }}>
                {n.text}{n.locked && <span style={{ fontSize: 10, color: 'var(--txt-dim)', marginLeft: 6 }}>고정</span>}
              </span>
              <button onClick={() => !n.locked && toggle(n.id)} disabled={n.locked}
                style={{ width: 70, fontSize: 11, fontWeight: 700, padding: '4px 0', borderRadius: 6, cursor: n.locked ? 'default' : 'pointer',
                  border: '1px solid var(--border)',
                  background: n.locked ? 'var(--bg-card)' : off ? 'rgba(239,68,68,0.12)' : 'rgba(16,185,129,0.12)',
                  color: n.locked ? 'var(--txt-dim)' : off ? 'var(--error)' : 'var(--success)' }}>
                {n.locked ? '표시' : off ? '숨김' : '표시'}
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ── 뉴스룸 커스텀 키워드 카테고리 관리 ──────────────────────────────────────────
// 뉴스룸 탭의 카테고리 칩으로 노출된다 (기본값 AI·반도체). query는 Google News
// 검색식(OR 연산 지원). key는 내장 카테고리(breaking/related/economy 등)와 겹치면
// 저장 시 서버가 걸러낸다.
function NewsroomKeywords() {
  const [items, setItems] = useState<FeedKeyword[]>([])
  const [loading, setLoading] = useState(true)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api.getFeedKeywords()
      .then((r) => setItems(r.items))
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false))
  }, [])

  const set = (i: number, k: keyof FeedKeyword, val: string) =>
    setItems((p) => p.map((it, idx) => (idx === i ? { ...it, [k]: val } : it)))
  const add = () => setItems((p) => [...p, { key: '', label: '', query: '' }])
  const del = (i: number) => setItems((p) => p.filter((_, idx) => idx !== i))

  const save = async () => {
    setError(null); setSaved(false)
    try {
      await api.setFeedKeywords(items)
      const fresh = await api.getFeedKeywords()  // 서버 정규화(중복·내장 충돌 제거) 반영
      setItems(fresh.items)
      setSaved(true)
      setTimeout(() => setSaved(false), 2500)
    } catch (e) {
      setError(String(e))
    }
  }

  const inp: CSSProperties = {
    padding: '6px 10px', fontSize: 12.5, background: 'var(--bg-surface)', color: 'var(--txt)',
    border: '1px solid var(--border)', borderRadius: 7,
  }

  return (
    <div className="section-card" style={{ maxWidth: 720 }}>
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: 8 }}>
        <h3 style={{ margin: 0 }}>뉴스룸 키워드 카테고리</h3>
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
          {saved && <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--success)' }}>✓ 저장됨</span>}
          <button onClick={add} style={miniBtn}>+ 키워드 추가</button>
          <button onClick={save}
            style={{ padding: '6px 16px', fontSize: 12, fontWeight: 700, cursor: 'pointer', borderRadius: 8, border: '1px solid transparent', background: 'linear-gradient(135deg, var(--accent), var(--accent-p))', color: '#fff' }}>
            저장
          </button>
        </span>
      </div>
      <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginBottom: 12, lineHeight: 1.6 }}>
        뉴스룸 상단 카테고리 칩으로 표시됩니다. 검색식은 Google News 문법(<code>OR</code> 연산)을 지원합니다.
        예: <code>반도체 OR HBM OR 파운드리</code>
      </div>
      {error && <div style={{ fontSize: 12, color: 'var(--error)', marginBottom: 10 }}>{error}</div>}
      {loading ? (
        <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>불러오는 중…</div>
      ) : items.length === 0 ? (
        <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>키워드가 없습니다 — "+ 키워드 추가"로 만들고 저장하세요.</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
          <div style={{ display: 'flex', gap: 8, fontSize: 10.5, fontWeight: 700, color: 'var(--txt-dim)', padding: '0 2px' }}>
            <span style={{ width: 90 }}>키 (영문)</span>
            <span style={{ width: 110 }}>표시 이름</span>
            <span style={{ flex: 1 }}>Google News 검색식</span>
            <span style={{ width: 28 }} />
          </div>
          {items.map((it, i) => (
            <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input style={{ ...inp, width: 90 }} value={it.key} placeholder="ai"
                onChange={(e) => set(i, 'key', e.target.value)} />
              <input style={{ ...inp, width: 110 }} value={it.label} placeholder="AI"
                onChange={(e) => set(i, 'label', e.target.value)} />
              <input style={{ ...inp, flex: 1 }} value={it.query} placeholder="AI OR 인공지능"
                onChange={(e) => set(i, 'query', e.target.value)} />
              <button onClick={() => del(i)} aria-label="삭제" title="삭제"
                style={{ width: 28, height: 28, borderRadius: 7, background: 'var(--bg-surface)', border: '1px solid var(--border)', color: 'var(--txt-dim)', cursor: 'pointer', fontSize: 12, flexShrink: 0 }}>
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ── 에이전트 활성화 + 세부 설정 (모델·max_turns) ──────────────────────────────
interface Draft { model: string; max_turns: string }

function AgentSettings() {
  const [agents, setAgents] = useState<AgentInfo[]>([])
  const [overrides, setOverrides] = useState<Record<string, AgentOverride>>({})
  const [defaults, setDefaults] = useState<Record<string, { model: string; max_turns: number }>>({})
  const [disabled, setDisabled] = useState<string[]>(() => {
    const a = getJSON<string[]>(STORAGE_KEYS.disabledAgents, []); return Array.isArray(a) ? a : []
  })
  const [lockedSet, setLockedSet] = useState<Set<string>>(new Set())
  const [draft, setDraft] = useState<Record<string, Draft>>({})
  const [savedName, setSavedName] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const load = useCallback(async () => {
    const [list, ov, dis] = await Promise.all([
      api.listAgents(), api.getAgentOverrides(), api.getDisabledAgents(),
    ])
    setAgents(list); setOverrides(ov.overrides); setDefaults(ov.defaults)
    // 백엔드가 비활성 상태의 source of truth — localStorage(표시용 캐시) 동기화
    setLockedSet(new Set(dis.locked))
    setDisabled(dis.disabled)
    setJSON(STORAGE_KEYS.disabledAgents, dis.disabled)
    const d: Record<string, Draft> = {}
    for (const a of list) {
      const o = ov.overrides[a.name]
      d[a.name] = {
        model: o?.model ?? '',  // 빈값=자동(역할별)
        max_turns: String(o?.max_turns ?? ov.defaults[a.name]?.max_turns ?? a.max_turns),
      }
    }
    setDraft(d)
  }, [])
  useEffect(() => { load().catch(() => {}) }, [load])

  // 백엔드에 비활성 목록 영속 + 라우팅 즉시 강제, localStorage는 표시 캐시로 동기화
  const setDisabledAll = (next: string[]) => {
    setDisabled(next); setJSON(STORAGE_KEYS.disabledAgents, next)
    api.setDisabledAgents(next)
      .then((r) => { setDisabled(r.disabled); setJSON(STORAGE_KEYS.disabledAgents, r.disabled) })
      .catch((e) => setErr(`비활성 설정 저장 실패: ${e}`))
  }
  const toggleEnable = (name: string) => {
    if (lockedSet.has(name)) return
    setDisabledAll(disabled.includes(name) ? disabled.filter((n) => n !== name) : [...disabled, name])
  }

  const save = async (name: string) => {
    const dr = draft[name]
    const turns = Number(dr.max_turns)
    if (!dr.max_turns.trim() || !Number.isInteger(turns) || turns < 1) {
      setErr(`${name}: 최대 턴은 1 이상의 정수여야 합니다 (기본값으로 되돌리려면 "기본" 사용)`)
      return
    }
    setErr(null)
    try {
      const r = await api.setAgentOverride(name, { model: dr.model, max_turns: turns })
      setOverrides(r.overrides)
      setSavedName(name); setTimeout(() => setSavedName((s) => (s === name ? null : s)), 1500)
    } catch (e) { setErr(String(e)) }
  }
  const resetOne = async (name: string) => {
    try {
      const r = await api.setAgentOverride(name, { model: '', max_turns: 0 })
      setOverrides(r.overrides)
      setDraft((d) => ({ ...d, [name]: { model: '', max_turns: String(defaults[name]?.max_turns ?? 15) } }))
    } catch { /* ignore */ }
  }

  const groups: Record<string, AgentInfo[]> = {}
  for (const a of agents) (groups[a.domain] ??= []).push(a)
  const order = ['general', 'dev', 'invest', 'wealth']

  const sel: CSSProperties = { background: 'var(--bg-surface)', color: 'var(--txt)', border: '1px solid var(--border)', borderRadius: 6, fontSize: 12, padding: '4px 6px' }

  return (
    <div className="section-card" style={{ maxWidth: 900 }}>
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: 8 }}>
        <h3 style={{ margin: 0 }}>에이전트 설정</h3>
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          <button onClick={() => setDisabledAll([])} style={miniBtn}>전체 활성화</button>
          <button onClick={() => setDisabledAll(agents.filter((a) => !lockedSet.has(a.name)).map((a) => a.name))} style={miniBtn}>전체 비활성</button>
        </span>
      </div>
      <div style={{ fontSize: 12, color: 'var(--txt-muted)', marginBottom: 14, lineHeight: 1.6 }}>
        에이전트별 활성 여부 · 모델 · 최대 턴(max_turns)을 조정합니다. 모델 "자동"은 역할별 기본 모델을 씁니다.
        설정은 서버에 저장되어 다음 미션부터 적용됩니다. 비활성 에이전트는 라우팅에서 제외되고 general로 대체됩니다.
        (라우터·대표·general·리스크 매니저는 항상 활성)
      </div>
      {err && <div style={{ fontSize: 12, color: 'var(--error)', marginBottom: 10,
        padding: '6px 10px', borderRadius: 6, background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.25)' }}>{err}</div>}
      {order.filter((d) => groups[d]?.length).map((d) => (
        <div key={d} style={{ marginBottom: 18 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--txt-muted)', marginBottom: 8, textTransform: 'uppercase', letterSpacing: 0.6 }}>
            {DOMAIN_KO[d] ?? d}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {groups[d].map((a) => {
              const off = disabled.includes(a.name)
              const locked = lockedSet.has(a.name)
              const dr = draft[a.name] ?? { model: '', max_turns: '15' }
              const isOverridden = !!overrides[a.name]
              const defModel = defaults[a.name]?.model ?? ''
              return (
                <div key={a.name} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '8px 10px',
                  background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 8, opacity: off ? 0.6 : 1 }}>
                  {/* 활성 토글 */}
                  <button onClick={() => !locked && toggleEnable(a.name)} disabled={locked}
                    title={locked ? '필수 에이전트(라우터·대표·general·리스크)는 비활성화 불가' : off ? '클릭하여 활성화' : '클릭하여 비활성화'}
                    style={{ width: 54, fontSize: 11, fontWeight: 700, padding: '4px 0', borderRadius: 6, cursor: locked ? 'default' : 'pointer',
                      border: '1px solid var(--border)', background: off ? 'rgba(239,68,68,0.12)' : 'rgba(16,185,129,0.12)',
                      color: off ? 'var(--error)' : 'var(--success)' }}>
                    {off ? 'OFF' : 'ON'}
                  </button>
                  {/* 이름 + 역할 */}
                  <span style={{ flex: '1 1 150px', minWidth: 120, display: 'flex', flexDirection: 'column' }}>
                    <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--txt)' }} title={a.description}>{a.name}</span>
                    <span style={{ fontSize: 10, color: 'var(--txt-dim)' }}>
                      {a.role === 'router' ? '라우터' : a.role === 'orchestrator' ? '대표' : '워커'}
                      {isOverridden && <span style={{ color: 'var(--warn)', marginLeft: 5 }}>· 사용자설정</span>}
                    </span>
                  </span>
                  {/* 모델 */}
                  <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--txt-muted)' }}>
                    모델
                    <select style={sel} value={dr.model}
                      onChange={(e) => setDraft((s) => ({ ...s, [a.name]: { ...dr, model: e.target.value } }))}>
                      {MODEL_OPTS.map((o) => (
                        <option key={o.v} value={o.v}>{o.v === '' ? `자동 (${modelShort(defModel)})` : o.label}</option>
                      ))}
                    </select>
                  </label>
                  {/* max_turns */}
                  <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--txt-muted)' }}>
                    최대 턴
                    <input style={{ ...sel, width: 56, textAlign: 'right' }} value={dr.max_turns} inputMode="numeric"
                      onChange={(e) => setDraft((s) => ({ ...s, [a.name]: { ...dr, max_turns: e.target.value } }))} />
                  </label>
                  <button onClick={() => save(a.name)} className="dash-btn-accent" style={{ padding: '5px 12px', fontSize: 11 }}>
                    {savedName === a.name ? '✓ 저장됨' : '저장'}
                  </button>
                  {isOverridden && <button onClick={() => resetOne(a.name)} style={miniBtn}>기본</button>}
                </div>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  )
}
