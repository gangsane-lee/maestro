import Chart, { ArgumentAxis, CommonSeriesSettings, Font as ChartFont, Grid, Label as ChartLabel, Legend as ChartLegend, Series as LineSeries, Tooltip as ChartTooltip, ValueAxis } from 'devextreme-react/chart'
import PieChart, { Connector, Font as PieFont, Label as PieLabel, Legend as PieLegend, Series as PieSeries, Tooltip as PieTooltip } from 'devextreme-react/pie-chart'
import DateBox from 'devextreme-react/date-box'
import { type ChangeEvent, type CSSProperties, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { ThemeContext } from '../App'
import { api, type AssetItem, type AssetItemSnapshot, type NetWorthSnapshot } from '../api/client'
import LoadingOverlay from '../components/LoadingOverlay'
import { getJSON, setJSON, STORAGE_KEYS } from '../lib/storage'
import { useEsc } from '../lib/useEsc'
import { fmtKRW, pnlColor } from '../lib/format'
import { localDate } from '../lib/date'

const toDateStr = (v: unknown) => (v instanceof Date ? localDate(v) : typeof v === 'string' ? v.slice(0, 10) : '')

const TH: CSSProperties = { padding: '10px 14px', fontSize: 11, fontWeight: 600, whiteSpace: 'nowrap' }
const TD: CSSProperties = { padding: '9px 14px', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }
const ICON_BTN: CSSProperties = { background: 'none', border: 'none', cursor: 'pointer', fontSize: 15, padding: '2px 6px', color: 'var(--txt-muted)' }
const EDIT_IN: CSSProperties = { width: 130, padding: '4px 7px', fontSize: 12, textAlign: 'right', background: 'var(--bg-surface)', color: 'var(--txt)', border: '1px solid var(--accent)', borderRadius: 6 }
const PIE_PALETTE = ['#60a5fa', '#34d399', '#a78bfa', '#fbbf24', '#f472b6', '#22d3ee', '#fb923c', '#84cc16', '#f87171', '#c084fc']
const DEFAULT_INSTITUTIONS = ['KB국민은행', '신한은행', '우리은행', '하나은행', 'NH농협은행', 'IBK기업은행', '카카오뱅크', '토스뱅크', '미래에셋증권', '삼성증권', '한국투자증권', 'NH투자증권', 'KB증권', '키움증권', '신한투자증권', '토스증권']
const HORIZON_KO: Record<string, string> = { current: '현재', retirement: '노후', other: '기타' }

// 자산 관리 참고용 미니 도넛 (영역·기관·현재/노후·자산vs부채 구성) — 라이트/다크 대응
function MiniPie({ title, data, theme }: { title: string; data: { label: string; value: number }[]; theme: 'dark' | 'light' }) {
  const txt = theme === 'dark' ? '#cbd5e1' : '#334155'
  const pos = data.filter((d) => d.value > 0)
  return (
    <div style={{ flex: '1 1 240px', minWidth: 230, background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '12px 14px' }}>
      <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--txt)', marginBottom: 6 }}>{title}</div>
      {pos.length === 0 ? (
        <div style={{ height: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, color: 'var(--txt-muted)' }}>데이터 없음</div>
      ) : (
        <PieChart key={theme} dataSource={pos} type="doughnut" palette={PIE_PALETTE} size={{ height: 210 }}>
          <PieSeries argumentField="label" valueField="value">
            <PieLabel visible position="columns" customizeText={(a: { valueText: string; percentText: string }) => a.percentText}>
              <PieFont color={txt} size={10} />
              <Connector visible width={0.7} />
            </PieLabel>
          </PieSeries>
          <PieLegend visible horizontalAlignment="center" verticalAlignment="bottom" font={{ size: 10, color: txt }} />
          <PieTooltip enabled customizeTooltip={(a: { argumentText: string; value: number }) => ({ text: `${a.argumentText}\n${fmtKRW(a.value)}` })} />
        </PieChart>
      )}
    </div>
  )
}

export default function Assets() {
  const { theme } = useContext(ThemeContext)
  const [sub, setSub] = useState<'dashboard' | 'overview' | 'data' | 'realestate'>('dashboard')
  return (
    <div>
      <div className="page-title">자산</div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 18 }}>
        {([['dashboard', '📊 대시보드'], ['overview', '💰 자산 현황'], ['data', '📈 데이터'], ['realestate', '🏠 부동산 계산기']] as const).map(([k, lbl]) => (
          <button key={k} onClick={() => setSub(k)}
            style={{ padding: '7px 18px', fontSize: 13, fontWeight: 700, cursor: 'pointer', borderRadius: 999,
              border: `1px solid ${sub === k ? 'transparent' : 'var(--border)'}`,
              background: sub === k ? 'linear-gradient(135deg, var(--accent), var(--accent-p))' : 'var(--bg-card)',
              color: sub === k ? '#fff' : 'var(--txt-muted)' }}>{lbl}</button>
        ))}
      </div>
      {sub === 'dashboard' && <AssetDashboard theme={theme} />}
      {sub === 'overview' && <AssetOverview theme={theme} />}
      {sub === 'data' && <AssetDataView theme={theme} />}
      {sub === 'realestate' && <RealEstateCalc />}
    </div>
  )
}

// ── 자산 대시보드 — 최신 스냅샷 요약 + 순자산 흐름(추이) + 최근 스냅샷 변화 ──────────
const DASH_KEYS = ['net', 'total', 'liab', 'change']
const DMOVE_BTN: CSSProperties = { background: 'none', border: 'none', cursor: 'pointer', color: 'var(--txt-dim)', fontSize: 11, padding: '0 3px', lineHeight: 1 }

function AssetDashboard({ theme }: { theme: 'dark' | 'light' }) {
  const [nw, setNw] = useState<NetWorthSnapshot[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [dord, setDord] = useState<string[]>(() => {
    try { const o = JSON.parse(localStorage.getItem('asset_dash_order') || '[]'); return Array.isArray(o) ? o : [] } catch { return [] }
  })
  const moveDash = (k: string, dir: number) => {
    const eff = [...new Set([...dord.filter((x) => DASH_KEYS.includes(x)), ...DASH_KEYS])]
    const i = eff.indexOf(k); const j = i + dir
    if (j < 0 || j >= eff.length) return
    ;[eff[i], eff[j]] = [eff[j], eff[i]]
    setDord(eff); try { localStorage.setItem('asset_dash_order', JSON.stringify(eff)) } catch { /* ignore */ }
  }
  const load = useCallback(async () => {
    setLoading(true)
    try {
      const s = new Date(); s.setMonth(s.getMonth() - 3)
      const d = await api.getNetWorthSnapshots(localDate(s), localDate(new Date()))
      setNw(d.items); setError(null)
    } catch (e) { setError(String(e)) } finally { setLoading(false) }
  }, [])
  useEffect(() => { load() }, [load])

  const axisColor = theme === 'dark' ? '#94a3b8' : '#64748b'
  const gridColor = theme === 'dark' ? 'rgba(148,163,184,0.14)' : 'rgba(100,116,139,0.16)'

  if (loading) return <LoadingOverlay label="자산 대시보드를 불러오는 중…" />

  if (error) {
    return <div style={{ padding: '14px', background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)', borderRadius: 8, fontSize: 12, color: 'var(--error)' }}>{error}</div>
  }
  if (nw.length === 0) {
    return (
      <div style={{ padding: '48px 0', textAlign: 'center', color: 'var(--txt-muted)', fontSize: 13, background: 'var(--bg-card)', border: '1px dashed var(--border)', borderRadius: 12 }}>
        아직 스냅샷이 없습니다. "데이터" 탭의 <b>📸 지금 스냅샷</b>으로 기록을 시작하면 여기에 흐름이 표시됩니다.<br />
        (매일 00:00 자동 기록 — 주기는 ADMIN에서 조정)
      </div>
    )
  }

  const latest = nw[nw.length - 1]
  const first = nw[0]
  const prev = nw.length > 1 ? nw[nw.length - 2] : null
  const dPeriod = latest.net_worth - first.net_worth
  const dDay = prev ? latest.net_worth - prev.net_worth : 0
  const recent = nw.map((r, i) => ({ ...r, delta: i > 0 ? r.net_worth - nw[i - 1].net_worth : 0 })).slice(-12).reverse()

  const effDash = [...new Set([...dord.filter((x) => DASH_KEYS.includes(x)), ...DASH_KEYS])]
  const dOrd = (k: string) => effDash.indexOf(k)
  const card = (key: string, label: string, value: number, color?: string, sub?: string) => (
    <div style={{ flex: '1 1 160px', minWidth: 150, order: dOrd(key), background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 18px' }}>
      <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 800, color: color ?? 'var(--txt)', fontVariantNumeric: 'tabular-nums', marginTop: 4 }}>{fmtKRW(value)}</div>
      {sub && <div style={{ fontSize: 11, color: 'var(--txt-dim)', marginTop: 4 }}>{sub}</div>}
    </div>
  )
  const signed = (n: number) => `${n >= 0 ? '+' : '−'}${fmtKRW(Math.abs(n))}`

  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ fontSize: 11, color: 'var(--txt-dim)' }}>최신 스냅샷 · {latest.date} (총 {nw.length}개 기록)</div>
      {/* 최신 스냅샷 요약 */}
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        {card('net', '순자산', latest.net_worth, pnlColor(latest.net_worth), `직전 대비 ${signed(dDay)}`)}
        {card('total', '총자산', latest.total_asset, 'var(--accent)')}
        {card('liab', '총부채', latest.total_liability, '#fb923c')}
        <div style={{ flex: '1 1 160px', minWidth: 150, order: dOrd('change'), background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 18px' }}>
          <div style={{ fontSize: 12, color: 'var(--txt-muted)' }}>기간 순자산 변화</div>
          <div style={{ fontSize: 22, fontWeight: 800, color: pnlColor(dPeriod), fontVariantNumeric: 'tabular-nums', marginTop: 4 }}>{signed(dPeriod)}</div>
          <div style={{ fontSize: 11, color: 'var(--txt-dim)', marginTop: 4 }}>{first.date} ~ {latest.date}</div>
        </div>
      </div>

      {/* 순자산 흐름(스냅샷 추이) */}
      <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 20px' }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--txt)', marginBottom: 12 }}>📈 순자산 흐름 <span style={{ fontSize: 11, color: 'var(--txt-muted)', fontWeight: 400 }}>· 최근 3개월 스냅샷</span></div>
        <Chart dataSource={nw} key={theme} redrawOnResize>
          <CommonSeriesSettings argumentField="date" type="spline" />
          <LineSeries valueField="net_worth" name="순자산" color="#3b82f6" width={2.5} />
          <LineSeries valueField="total_asset" name="총자산" color="#34d399" width={2} />
          <LineSeries valueField="total_liability" name="총부채" color="#fb923c" width={2} dashStyle="dash" />
          <ArgumentAxis><ChartLabel><ChartFont color={axisColor} size={10} /></ChartLabel><Grid visible color={gridColor} /></ArgumentAxis>
          <ValueAxis><ChartLabel customizeText={(e: { value: string | number | Date }) => `${Math.round(Number(e.value) / 10000).toLocaleString('ko-KR')}만`}><ChartFont color={axisColor} size={10} /></ChartLabel><Grid visible color={gridColor} /></ValueAxis>
          <ChartLegend visible horizontalAlignment="center" verticalAlignment="top" font={{ size: 11, color: axisColor }} />
          <ChartTooltip enabled customizeTooltip={(arg: { seriesName: string; argument: string; value: number }) => ({ text: `${arg.argument}\n${arg.seriesName} ${fmtKRW(arg.value)}` })} />
        </Chart>
      </div>

      {/* 최근 스냅샷 변화 */}
      <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
        <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)', fontSize: 14, fontWeight: 700, color: 'var(--txt)' }}>🗓 최근 스냅샷 변화</div>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead><tr style={{ color: 'var(--txt-muted)', textAlign: 'right', fontSize: 11, background: 'var(--bg-surface)' }}>
              <th style={{ ...TH, textAlign: 'left' }}>날짜</th><th style={TH}>순자산</th><th style={TH}>직전 대비</th><th style={TH}>총자산</th><th style={TH}>총부채</th>
            </tr></thead>
            <tbody>
              {recent.map((r) => (
                <tr key={r.date} style={{ borderTop: '1px solid var(--border)', color: 'var(--txt)', textAlign: 'right' }}>
                  <td style={{ ...TD, textAlign: 'left', fontWeight: 600 }}>{r.date}</td>
                  <td style={{ ...TD, fontWeight: 700 }}>{fmtKRW(r.net_worth)}</td>
                  <td style={{ ...TD, color: pnlColor(r.delta), fontVariantNumeric: 'tabular-nums' }}>{r.delta === 0 ? '—' : signed(r.delta)}</td>
                  <td style={{ ...TD, color: 'var(--txt-muted)' }}>{fmtKRW(r.total_asset)}</td>
                  <td style={{ ...TD, color: '#fb923c' }}>{fmtKRW(r.total_liability)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  )
}

// ── 자산 현황 — 등록/편집/삭제 + 영역 그룹 + 현재/노후 구분 + 동적 차트 ──────────
function AssetOverview({ theme }: { theme: 'dark' | 'light' }) {
  const [items, setItems] = useState<AssetItem[]>([])
  const [groupOrder, setGroupOrder] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)   // 최초 로드 동안 중앙 로딩 표시
  const [vfilter, setVfilter] = useState<'all' | 'current' | 'retirement' | 'other'>('all')
  const [adding, setAdding] = useState(false)   // 자산 추가 팝업
  // 신규 등록
  const [name, setName] = useState('')
  const [amount, setAmount] = useState('')
  const [kind, setKind] = useState<'asset' | 'liability'>('asset')
  const [group, setGroup] = useState('')
  const [inst, setInst] = useState('')
  const [horizon, setHorizon] = useState<'current' | 'retirement' | 'other'>('current')
  // 편집
  const [editId, setEditId] = useState<number | null>(null)
  const [ev, setEv] = useState({ name: '', amount: '', kind: 'asset', group: '', inst: '', horizon: 'current' })
  // 주식 자산(자동) 은행/증권 인라인 편집
  const [editingSec, setEditingSec] = useState(false)
  const [secVal, setSecVal] = useState('')
  // 요약 카드 좌우 순서 (localStorage 영속)
  // 요약 카드 순서(좌우 이동·저장). '현재 자산' 카드는 제거됨 — 항상 필터링.
  const [cardOrder, setCardOrder] = useState<string[]>(() => {
    const o = getJSON<string[]>(STORAGE_KEYS.assetCardOrder, [])
    const base = Array.isArray(o) && o.length ? o : ['retirement', 'total', 'net']
    return base.filter((k) => k !== 'current')
  })
  const moveCard = (shown: string[], idx: number, dir: number) => {
    const j = idx + dir
    if (j < 0 || j >= shown.length) return
    const arr = [...shown]
    ;[arr[idx], arr[j]] = [arr[j], arr[idx]]
    setCardOrder(arr); setJSON(STORAGE_KEYS.assetCardOrder, arr)
  }

  const load = useCallback(async () => {
    try {
      const d = await api.getAssets()
      setItems(d.items); setGroupOrder(d.group_order || [])
      setError(null)
    } catch (e) { setError(String(e)) } finally { setLoading(false) }
  }, [])
  useEffect(() => { load() }, [load])
  // 증권 기말자산(자동 항목)이 증권 탭에서 갱신되면 자산 탭에도 반영 — 60초 폴링 + 복귀 시
  useEffect(() => {
    const tick = () => { if (!document.hidden) load() }
    const id = setInterval(tick, 60_000)
    document.addEventListener('visibilitychange', tick)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', tick) }
  }, [load])

  const groupOf = (it: AssetItem) => (it.group_name || '').trim() || '미분류'
  const hzOf = (it: AssetItem): 'current' | 'retirement' | 'other' =>
    it.horizon === 'retirement' ? 'retirement' : it.horizon === 'other' ? 'other' : 'current'
  const groupNames = useMemo(() => {
    const present: string[] = []
    for (const it of items) { const g = groupOf(it); if (!present.includes(g)) present.push(g) }
    const ordered = groupOrder.filter((g) => present.includes(g))
    for (const g of present) if (!ordered.includes(g)) ordered.push(g)
    return ordered
  }, [items, groupOrder])
  const existingGroups = useMemo(() => Array.from(new Set(items.map(groupOf))), [items])
  const instOptions = useMemo(() => Array.from(new Set([...items.map((i) => i.institution || '').filter(Boolean), ...DEFAULT_INSTITUTIONS])), [items])

  // 합계 (현재/노후 구분)
  const sum = (f: (it: AssetItem) => boolean) => items.filter(f).reduce((s, it) => s + it.amount, 0)
  const assetSum = sum((i) => i.kind === 'asset')
  const liabSum = sum((i) => i.kind === 'liability')
  const currentA = sum((i) => i.kind === 'asset' && hzOf(i) === 'current')
  const currentL = sum((i) => i.kind === 'liability' && hzOf(i) === 'current')  // 현재 부채
  const retireA = sum((i) => i.kind === 'asset' && hzOf(i) === 'retirement')
  const otherA = sum((i) => i.kind === 'asset' && hzOf(i) === 'other')  // 총자산에만 포함
  const securitiesA = sum((i) => i.auto === true && i.kind === 'asset')  // 주식 자산(자동 연동)
  const availableA = currentA - currentL  // 가용자산 = 현재 자산 − 현재 부채(영역 순액 합과 일치)
  const net = assetSum - liabSum

  // 차트 데이터 (items 변경 시 자동 갱신)
  const charts = useMemo(() => {
    const agg = (key: (it: AssetItem) => string) => {
      const m = new Map<string, number>()
      for (const it of items) if (it.kind === 'asset') m.set(key(it), (m.get(key(it)) || 0) + it.amount)
      return [...m.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value)
    }
    return {
      byGroup: agg(groupOf),
      byInst: agg((it) => (it.institution || '').trim() || '미지정'),
      byHorizon: [{ label: '현재', value: currentA }, { label: '노후', value: retireA }, { label: '기타', value: otherA }],
      assetLiab: [{ label: '자산', value: assetSum }, { label: '부채', value: liabSum }],
    }
  }, [items]) // eslint-disable-line react-hooks/exhaustive-deps

  const add = async () => {
    const amt = Number(amount.replace(/,/g, ''))
    if (!name.trim() || !Number.isFinite(amt)) { setError('자산명과 금액(숫자)을 입력하세요'); return }
    try {
      await api.createAsset({ name: name.trim(), amount: amt, kind, group_name: group.trim(), institution: inst.trim(), horizon })
      setName(''); setAmount(''); setKind('asset'); setInst(''); setGroup(''); setAdding(false); await load()
    } catch (e) { setError(String(e)) }
  }
  const onAddKey = (e: { key: string }) => { if (e.key === 'Enter') add() }
  useEsc(adding, () => setAdding(false))
  const startEdit = (a: AssetItem) => { setEditId(a.id); setEv({ name: a.name, amount: String(a.amount), kind: a.kind, group: a.group_name || '', inst: a.institution || '', horizon: hzOf(a) }) }
  const save = async (id: number) => {
    const amt = Number(ev.amount.replace(/,/g, ''))
    if (!ev.name.trim() || !Number.isFinite(amt)) { setError('자산명과 금액(숫자)을 입력하세요'); return }
    try { await api.updateAsset(id, { name: ev.name.trim(), amount: amt, kind: ev.kind, group_name: ev.group.trim(), institution: ev.inst.trim(), horizon: ev.horizon }); setEditId(null); await load() }
    catch (e) { setError(String(e)) }
  }
  const del = async (a: AssetItem) => {
    if (a.id == null) return
    if (!window.confirm(`"${a.name}" 자산을 삭제할까요?`)) return
    try { await api.deleteAsset(a.id); await load() } catch (e) { setError(String(e)) }
  }
  // 항목 순서 이동 — 화면(필터) 인접 항목과 위치를 맞바꿔 전체 순서로 재정렬 전송
  const moveItem = (g: string, id: number, dir: number, disp: AssetItem[]) => {
    const idx = disp.findIndex((it) => it.id === id)
    const j = idx + dir
    if (idx < 0 || j < 0 || j >= disp.length) return
    const aId = id, bId = disp[j].id as number
    const fullIds = items.filter((it) => it.id != null).map((it) => it.id as number)
    const ai = fullIds.indexOf(aId), bi = fullIds.indexOf(bId)
    ;[fullIds[ai], fullIds[bi]] = [fullIds[bi], fullIds[ai]]
    api.reorderAssets(fullIds).then(load).catch((e) => setError(String(e)))
  }
  const moveGroup = (idx: number, dir: number) => {
    const j = idx + dir
    if (j < 0 || j >= groupNames.length) return
    const arr = [...groupNames];[arr[idx], arr[j]] = [arr[j], arr[idx]]
    api.setAssetGroupOrder(arr).then(load).catch((e) => setError(String(e)))
  }
  // 주식 자산(자동) 은행/증권 저장
  const saveSecInst = async () => {
    try { await api.setSecuritiesMeta(secVal.trim()); setEditingSec(false); await load() }
    catch (e) { setError(String(e)) }
  }
  const viewItems = useMemo(() => items.filter((it) => vfilter === 'all' || hzOf(it) === vfilter), [items, vfilter])

  const ordBtn = (disabled: boolean): CSSProperties => ({ ...ICON_BTN, opacity: disabled ? 0.25 : 1, cursor: disabled ? 'default' : 'pointer', fontSize: 13 })
  const cardDefs: Record<string, { label: string; value: number; color?: string; hint: string }> = {
    current: { label: '현재 자산', value: currentA, hint: `주식 자산 ${fmtKRW(securitiesA)} + 그 외 현재 자산 ${fmtKRW(currentA - securitiesA)} = ${fmtKRW(currentA)} (자동 연동 주식 포함)` },
    retirement: { label: '노후 자산', value: retireA, color: '#a78bfa', hint: '구분=노후인 자산 합계 (별도 관리)' },
    total: { label: '총자산', value: assetSum - liabSum, hint: `현재 ${fmtKRW(currentA)} + 노후 ${fmtKRW(retireA)} + 기타 ${fmtKRW(otherA)} − 부채 ${fmtKRW(liabSum)}` },
    net: { label: '순자산', value: net, color: pnlColor(net), hint: `자산 ${fmtKRW(assetSum)} − 부채 ${fmtKRW(liabSum)}` },
    available: { label: '가용자산', value: availableA, color: '#22d3ee', hint: `현재 자산 ${fmtKRW(currentA)} − 현재 부채 ${fmtKRW(currentL)} (영역별 순액 합과 일치)` },
  }
  const renderCard = (k: string, idx: number, total: number, shown: string[]): ReactNode => {
    const d = cardDefs[k]
    if (!d) return null
    return (
      <div key={k} style={{ flex: '1 1 0', minWidth: 200, background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 20px' }}>
        <div style={{ fontSize: 12.5, color: 'var(--txt-muted)' }}>{d.label}</div>
        <div style={{ fontSize: 23, fontWeight: 800, color: d.color ?? 'var(--txt)', fontVariantNumeric: 'tabular-nums', marginTop: 3 }}>{fmtKRW(d.value)}</div>
        <div style={{ fontSize: 10.5, color: 'var(--txt-dim)', marginTop: 5, lineHeight: 1.4 }}>{d.hint}</div>
      </div>
    )
  }
  const inp: CSSProperties = { padding: '7px 10px', fontSize: 13, background: 'var(--bg-surface)', color: 'var(--txt)', border: '1px solid var(--border)', borderRadius: 7 }
  const badge = (text: string, color: string, bg: string): ReactNode => (
    <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: bg, color }}>{text}</span>
  )

  if (loading) {
    return <LoadingOverlay label="자산 정보를 불러오는 중…" />
  }

  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* 자동완성 목록 — 항상 렌더(행 편집/추가 팝업 공용) */}
      <datalist id="asset-groups">{existingGroups.map((g) => <option key={g} value={g} />)}</datalist>
      <datalist id="asset-insts">{instOptions.map((g) => <option key={g} value={g} />)}</datalist>
      {error && <div style={{ padding: '10px 14px', background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)', borderRadius: 8, fontSize: 12, color: 'var(--error)' }}>{error}</div>}
      {/* 스냅샷 버튼은 "데이터" 탭으로 이동 (증권과 위치 통일) */}
      {/* 자산 합 카드 — 노후·총자산·순자산·가용자산 (◀▶ 좌우 이동·저장) */}
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
        {(() => {
          const shown = cardOrder.filter((k) => k !== 'current')
          for (const k of ['retirement', 'total', 'net', 'available']) if (!shown.includes(k)) shown.push(k)
          return shown.map((k, idx) => renderCard(k, idx, shown.length, shown))
        })()}
      </div>

      {/* 현재/노후 필터 + 자산 추가 버튼 */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        {([['all', '전체'], ['current', '현재'], ['retirement', '노후'], ['other', '기타']] as const).map(([k, lbl]) => (
          <button key={k} onClick={() => setVfilter(k)}
            style={{ padding: '6px 16px', fontSize: 12, fontWeight: 700, cursor: 'pointer', borderRadius: 999,
              border: `1px solid ${vfilter === k ? 'transparent' : 'var(--border)'}`,
              background: vfilter === k ? 'linear-gradient(135deg, var(--accent), var(--accent-p))' : 'var(--bg-card)',
              color: vfilter === k ? '#fff' : 'var(--txt-muted)' }}>{lbl}</button>
        ))}
        <span style={{ fontSize: 11, color: 'var(--txt-dim)' }}>순서 변경(▲▼)은 전체 보기에서</span>
        <button onClick={() => setAdding(true)} className="dash-btn-accent" style={{ marginLeft: 'auto', padding: '7px 16px', fontSize: 13 }}>＋ 자산 추가</button>
      </div>

      {/* 자산 추가 팝업 — 평소엔 숨김, ESC/취소로 닫기, Enter로 추가 */}
      {adding && (
        <div onClick={() => setAdding(false)}
          style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div onClick={(e) => e.stopPropagation()}
            style={{ width: 440, maxWidth: '92vw', background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 14, padding: '20px 22px', boxShadow: '0 16px 48px rgba(0,0,0,0.45)' }}>
            <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--txt)', marginBottom: 14 }}>자산 추가</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <input autoFocus placeholder="자산명 (예: 전세 보증금, IRP)" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={onAddKey} style={{ ...inp, width: '100%' }} />
              <div style={{ display: 'flex', gap: 8 }}>
                <input placeholder="영역 (부동산/금융/연금)" list="asset-groups" value={group} onChange={(e) => setGroup(e.target.value)} onKeyDown={onAddKey} style={{ ...inp, flex: 1 }} />
                <input placeholder="은행/증권" list="asset-insts" value={inst} onChange={(e) => setInst(e.target.value)} onKeyDown={onAddKey} style={{ ...inp, flex: 1 }} />
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <select value={horizon} onChange={(e) => setHorizon(e.target.value as 'current' | 'retirement' | 'other')} style={{ ...inp, flex: 1 }}>
                  <option value="current">현재</option>
                  <option value="retirement">노후</option>
                  <option value="other">기타</option>
                </select>
                <select value={kind} onChange={(e) => setKind(e.target.value as 'asset' | 'liability')} style={{ ...inp, flex: 1 }}>
                  <option value="asset">자산</option>
                  <option value="liability">부채</option>
                </select>
                <input placeholder="금액(원)" value={amount} inputMode="numeric" onChange={(e) => setAmount(e.target.value)} onKeyDown={onAddKey} style={{ ...inp, flex: 1, textAlign: 'right' }} />
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 18 }}>
              <button onClick={() => setAdding(false)} style={{ ...inp, cursor: 'pointer', fontWeight: 700, color: 'var(--txt-muted)' }}>취소 (ESC)</button>
              <button onClick={add} className="dash-btn-accent" style={{ padding: '7px 18px', fontSize: 13 }}>＋ 추가 (Enter)</button>
            </div>
          </div>
        </div>
      )}

      {/* 영역별 그룹 */}
      {groupNames.map((g) => {
        const gAll = viewItems.filter((it) => groupOf(it) === g)
        if (gAll.length === 0) return null
        const gi = groupNames.indexOf(g)
        const gTotal = gAll.reduce((s, it) => s + (it.kind === 'liability' ? -it.amount : it.amount), 0)
        const dispUser = gAll.filter((it) => it.id != null)
        return (
          <div key={g} style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '11px 16px', background: 'var(--bg-surface)', borderBottom: '1px solid var(--border)' }}>
              {vfilter === 'all' && (
                <span style={{ display: 'flex', flexDirection: 'column', lineHeight: 0.9 }}>
                  <button style={ordBtn(gi === 0)} title="영역 위로" onClick={() => moveGroup(gi, -1)}>▲</button>
                  <button style={ordBtn(gi === groupNames.length - 1)} title="영역 아래로" onClick={() => moveGroup(gi, 1)}>▼</button>
                </span>
              )}
              <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--txt)' }}>{g}</span>
              <span style={{ fontSize: 11, color: 'var(--txt-muted)' }}>· {gAll.length}건</span>
              <span style={{ marginLeft: 'auto', fontSize: 14, fontWeight: 800, color: pnlColor(gTotal), fontVariantNumeric: 'tabular-nums' }}>{gTotal < 0 ? '−' : ''}{fmtKRW(Math.abs(gTotal))}</span>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', minWidth: 680, borderCollapse: 'collapse', fontSize: 13, tableLayout: 'fixed' }}>
                <colgroup>
                  <col />
                  <col style={{ width: 150 }} />
                  <col style={{ width: 92 }} />
                  <col style={{ width: 92 }} />
                  <col style={{ width: 150 }} />
                  <col style={{ width: 150 }} />
                </colgroup>
                <thead>
                  <tr style={{ color: 'var(--txt-muted)', textAlign: 'right', fontSize: 11 }}>
                    <th style={{ ...TH, textAlign: 'left' }}>자산명</th>
                    <th style={{ ...TH, textAlign: 'left' }}>은행/증권</th>
                    <th style={TH}>유형</th>
                    <th style={TH}>구분</th>
                    <th style={TH}>금액</th>
                    <th style={TH}>관리</th>
                  </tr>
                </thead>
                <tbody>
                  {gAll.map((a) => {
                    const editing = editId === a.id && a.id != null
                    const ui = a.id != null ? dispUser.findIndex((x) => x.id === a.id) : -1
                    return (
                      <tr key={a.id ?? a.name} style={{ borderTop: '1px solid var(--border)', color: 'var(--txt)', textAlign: 'right' }}>
                        <td style={{ ...TD, textAlign: 'left', fontWeight: 600 }}>
                          {editing ? (
                            <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              <input style={{ ...EDIT_IN, width: 150, textAlign: 'left' }} value={ev.name} onChange={(e) => setEv((v) => ({ ...v, name: e.target.value }))} />
                              <input style={{ ...EDIT_IN, width: 110, textAlign: 'left' }} list="asset-groups" placeholder="영역" value={ev.group} onChange={(e) => setEv((v) => ({ ...v, group: e.target.value }))} />
                            </span>
                          ) : a.name}
                          {a.auto && <span style={{ fontSize: 10, color: 'var(--txt-dim)', marginLeft: 6 }}>· 연동(자동)</span>}
                        </td>
                        <td style={{ ...TD, textAlign: 'left', color: 'var(--txt-muted)' }}>
                          {a.auto
                            ? (editingSec
                              ? <input autoFocus style={{ ...EDIT_IN, width: 120, textAlign: 'left' }} list="asset-insts" placeholder="은행/증권" value={secVal}
                                  onChange={(e) => setSecVal(e.target.value)}
                                  onKeyDown={(e) => { if (e.key === 'Enter') saveSecInst(); if (e.key === 'Escape') setEditingSec(false) }} />
                              : (a.institution || '—'))
                            : editing ? <input style={{ ...EDIT_IN, width: 120, textAlign: 'left' }} list="asset-insts" placeholder="은행/증권" value={ev.inst} onChange={(e) => setEv((v) => ({ ...v, inst: e.target.value }))} />
                              : (a.institution || '—')}
                        </td>
                        <td style={TD}>
                          {editing ? (
                            <select value={ev.kind} onChange={(e) => setEv((v) => ({ ...v, kind: e.target.value }))} style={{ ...EDIT_IN, width: 74 }}>
                              <option value="asset">자산</option><option value="liability">부채</option>
                            </select>
                          ) : badge(a.kind === 'liability' ? '부채' : '자산', a.kind === 'liability' ? '#fb923c' : '#34d399', a.kind === 'liability' ? 'rgba(251,146,60,0.12)' : 'rgba(16,185,129,0.10)')}
                        </td>
                        <td style={TD}>
                          {editing ? (
                            <select value={ev.horizon} onChange={(e) => setEv((v) => ({ ...v, horizon: e.target.value }))} style={{ ...EDIT_IN, width: 74 }}>
                              <option value="current">현재</option><option value="retirement">노후</option><option value="other">기타</option>
                            </select>
                          ) : badge(HORIZON_KO[hzOf(a)], hzOf(a) === 'retirement' ? '#a78bfa' : 'var(--txt-muted)', hzOf(a) === 'retirement' ? 'rgba(167,139,250,0.14)' : 'var(--bg-surface)')}
                        </td>
                        <td style={{ ...TD, fontWeight: 700, color: a.kind === 'liability' ? '#fb923c' : 'var(--txt)' }}>
                          {editing ? <input style={{ ...EDIT_IN, width: 110 }} value={ev.amount} inputMode="numeric" onChange={(e) => setEv((v) => ({ ...v, amount: e.target.value }))} onKeyDown={(e) => { if (e.key === 'Enter') save(a.id as number); if (e.key === 'Escape') setEditId(null) }} />
                            : `${a.kind === 'liability' ? '−' : ''}${fmtKRW(a.amount)}`}
                        </td>
                        <td style={{ ...TD, whiteSpace: 'nowrap' }}>
                          {a.auto ? (
                            editingSec ? (
                              <>
                                <button style={{ ...ICON_BTN, color: 'var(--success)' }} title="저장" onClick={saveSecInst}>저장</button>
                                <button style={ICON_BTN} title="취소" onClick={() => setEditingSec(false)}>✕</button>
                              </>
                            ) : (
                              <button style={ICON_BTN} title="은행/증권 편집" onClick={() => { setSecVal(a.institution || ''); setEditingSec(true) }}>✏️ 은행</button>
                            )
                          ) : editing ? (
                              <>
                                <button style={{ ...ICON_BTN, color: 'var(--success)' }} onClick={() => save(a.id as number)}>저장</button>
                                <button style={ICON_BTN} onClick={() => setEditId(null)}>✕</button>
                              </>
                            ) : (
                              <>
                                {vfilter === 'all' && <button style={ordBtn(ui <= 0)} title="위로" onClick={() => moveItem(g, a.id as number, -1, dispUser)}>▲</button>}
                                {vfilter === 'all' && <button style={ordBtn(ui < 0 || ui >= dispUser.length - 1)} title="아래로" onClick={() => moveItem(g, a.id as number, 1, dispUser)}>▼</button>}
                                <button style={ICON_BTN} title="수정" onClick={() => startEdit(a)}>✏️</button>
                                <button style={{ ...ICON_BTN, color: 'var(--error)' }} title="삭제" onClick={() => del(a)}>🗑️</button>
                              </>
                            )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )
      })}

      {viewItems.length === 0 && (
        <div style={{ padding: '32px 0', textAlign: 'center', color: 'var(--txt-muted)', fontSize: 13,
          background: 'var(--bg-card)', border: '1px dashed var(--border)', borderRadius: 12 }}>
          {vfilter === 'all'
            ? '등록된 자산이 없습니다. 우상단 "＋ 자산 추가"로 등록하세요.'
            : `"${vfilter === 'current' ? '현재' : vfilter === 'retirement' ? '노후' : '기타'}"로 분류된 자산이 없습니다. 자산 편집에서 구분을 변경하면 여기에 표시됩니다.`}
        </div>
      )}

      {/* 자산 관리 참고 차트 — items 변경 시 즉시 반영 */}
      <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--txt)', marginTop: 4 }}>📊 자산 구성 (참고)</div>
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
        <MiniPie title="영역별 자산" data={charts.byGroup} theme={theme} />
        <MiniPie title="구분별 (현재·노후·기타)" data={charts.byHorizon} theme={theme} />
        <MiniPie title="기관별 자산" data={charts.byInst} theme={theme} />
        <MiniPie title="자산 vs 부채" data={charts.assetLiab} theme={theme} />
      </div>

      <div style={{ fontSize: 11, color: 'var(--txt-dim)' }}>
        증권 기말자산은 증권 탭과 자동 연동(현재 자산)됩니다. 보증금·대출·IRP·연금 등은 영역·기관·구분(현재/노후)과 함께 등록하세요.
        노후 자산은 상단 요약·필터·차트에서 별도로 구분됩니다. 차트는 추가/삭제/변경 시 즉시 갱신됩니다.
      </div>
    </section>
  )
}

// ── 데이터 — 순자산 추이 차트 + 전체/개별 스냅샷 그리드(편집·삭제) ─────────────────
function AssetDataView({ theme }: { theme: 'dark' | 'light' }) {
  const [start, setStart] = useState(() => { const d = new Date(); d.setMonth(d.getMonth() - 1); return localDate(d) })
  const [end, setEnd] = useState(() => localDate(new Date()))
  const [view, setView] = useState<'chart' | 'grid'>('chart')
  const [nw, setNw] = useState<NetWorthSnapshot[]>([])
  const [items, setItems] = useState<AssetItemSnapshot[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [seeding, setSeeding] = useState(false)
  // 편집 상태
  const [editDate, setEditDate] = useState<string | null>(null)
  const [editNw, setEditNw] = useState({ total_asset: '', total_liability: '', net_worth: '' })
  const [editItem, setEditItem] = useState<{ date: string; name: string } | null>(null)
  const [editAmt, setEditAmt] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [a, b] = await Promise.all([api.getNetWorthSnapshots(start, end), api.getAssetItemSnapshots(start, end)])
      setNw(a.items); setItems(b.items); setError(null)
    } catch (e) { setError(String(e)) } finally { setLoading(false) }
  }, [start, end])
  useEffect(() => { load() }, [load])

  // 자산 스냅샷 즉시 기록 (증권과 동일하게 데이터 탭에 위치)
  const snapshotNow = useCallback(async () => {
    setSeeding(true)
    try { await api.createAssetSnapshotNow(); await load() }
    catch (e) { setError(String(e)) }
    finally { setSeeding(false) }
  }, [load])

  const axisColor = theme === 'dark' ? '#94a3b8' : '#64748b'
  const gridColor = theme === 'dark' ? 'rgba(148,163,184,0.14)' : 'rgba(100,116,139,0.16)'

  // 개별 자산 추이 (항목별 멀티라인)
  const { itemData, names } = useMemo(() => {
    if (items.length === 0) return { itemData: [] as Record<string, number | string>[], names: [] as string[] }
    const last = items[items.length - 1].date
    const top = items.filter((r) => r.date === last).sort((a, b) => b.amount - a.amount).slice(0, 8).map((r) => r.name)
    const byDate = new Map<string, Record<string, number | string>>()
    for (const r of items) {
      if (!top.includes(r.name)) continue
      const row = byDate.get(r.date) ?? { date: r.date }
      row[r.name] = Math.round(r.amount)
      byDate.set(r.date, row)
    }
    return { itemData: [...byDate.values()], names: top }
  }, [items])

  const PALETTE = ['#60a5fa', '#34d399', '#a78bfa', '#fbbf24', '#f472b6', '#22d3ee', '#fb923c', '#84cc16']

  const delNw = async (date: string) => { if (window.confirm(`${date} 순자산 스냅샷을 삭제할까요?`)) { try { await api.deleteNetWorthSnapshot(date); await load() } catch (e) { setError(String(e)) } } }
  const startNwEdit = (r: NetWorthSnapshot) => { setEditDate(r.date); setEditNw({ total_asset: String(r.total_asset), total_liability: String(r.total_liability), net_worth: String(r.net_worth) }) }
  const saveNw = async (date: string) => {
    const b = { total_asset: Number(editNw.total_asset), total_liability: Number(editNw.total_liability), net_worth: Number(editNw.net_worth) }
    if (!Object.values(b).every(Number.isFinite)) { setError('숫자만 입력하세요'); return }
    try { await api.updateNetWorthSnapshot(date, b); setEditDate(null); await load() } catch (e) { setError(String(e)) }
  }
  const delItem = async (r: AssetItemSnapshot) => { if (window.confirm(`${r.date} · ${r.name} 삭제할까요?`)) { try { await api.deleteAssetItemSnapshot(r.date, r.name); await load() } catch (e) { setError(String(e)) } } }
  const saveItem = async (r: AssetItemSnapshot) => {
    const amt = Number(editAmt)
    if (!Number.isFinite(amt)) { setError('숫자만 입력하세요'); return }
    try { await api.updateAssetItemSnapshot(r.date, r.name, amt); setEditItem(null); await load() } catch (e) { setError(String(e)) }
  }

  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* 기간 + 프리셋 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, color: 'var(--txt-muted)', fontWeight: 600 }}>기간</span>
        <DateBox value={start} type="date" displayFormat="yyyy-MM-dd" width={150} onValueChanged={(e) => setStart(toDateStr(e.value))} />
        <span style={{ color: 'var(--txt-muted)' }}>~</span>
        <DateBox value={end} type="date" displayFormat="yyyy-MM-dd" width={150} onValueChanged={(e) => setEnd(toDateStr(e.value))} />
        {([['1M', 1], ['3M', 3], ['6M', 6], ['1Y', 12]] as const).map(([l, m]) => (
          <button key={l} onClick={() => { const e = new Date(); const s = new Date(); s.setMonth(s.getMonth() - m); setStart(localDate(s)); setEnd(localDate(e)) }}
            style={{ padding: '5px 11px', fontSize: 11, fontWeight: 700, cursor: 'pointer', borderRadius: 7, background: 'var(--bg-card)', color: 'var(--txt-muted)', border: '1px solid var(--border)' }}>{l}</button>
        ))}
        <button onClick={snapshotNow} disabled={seeding}
          style={{ marginLeft: 'auto', padding: '6px 14px', fontSize: 12, fontWeight: 700, cursor: 'pointer', borderRadius: 8,
            background: 'rgba(59,130,246,0.12)', color: '#60a5fa', border: '1px solid rgba(59,130,246,0.3)', opacity: seeding ? 0.5 : 1 }}>
          {seeding ? '기록 중…' : '📸 지금 스냅샷'}
        </button>
      </div>

      <div style={{ display: 'flex', gap: 8 }}>
        {([['chart', '📈 차트'], ['grid', '📋 데이터 그리드']] as const).map(([k, l]) => (
          <button key={k} onClick={() => setView(k)}
            style={{ padding: '6px 16px', fontSize: 12, fontWeight: 700, cursor: 'pointer', borderRadius: 999,
              border: `1px solid ${view === k ? 'transparent' : 'var(--border)'}`,
              background: view === k ? 'linear-gradient(135deg, var(--accent), var(--accent-p))' : 'var(--bg-card)',
              color: view === k ? '#fff' : 'var(--txt-muted)' }}>{l}</button>
        ))}
      </div>

      {error && <div style={{ padding: '10px 14px', background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)', borderRadius: 8, fontSize: 12, color: 'var(--error)' }}>{error}</div>}

      {view === 'chart' && (
        <>
          <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 20px' }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--txt)', marginBottom: 12 }}>📈 순자산 추이</div>
            {nw.length === 0 ? (
              <div style={{ padding: '36px 0', textAlign: 'center', color: 'var(--txt-muted)', fontSize: 13 }}>{loading ? '불러오는 중…' : '스냅샷이 없습니다. 위 "📸 지금 스냅샷"으로 기록하세요.'}</div>
            ) : (
              <Chart dataSource={nw} key={theme} redrawOnResize>
                <CommonSeriesSettings argumentField="date" type="spline" />
                <LineSeries valueField="net_worth" name="순자산" color="#3b82f6" width={2.5} />
                <LineSeries valueField="total_asset" name="총자산" color="#34d399" width={2} />
                <LineSeries valueField="total_liability" name="총부채" color="#fb923c" width={2} dashStyle="dash" />
                <ArgumentAxis><ChartLabel><ChartFont color={axisColor} size={10} /></ChartLabel><Grid visible color={gridColor} /></ArgumentAxis>
                <ValueAxis><ChartLabel customizeText={(e: { value: string | number | Date }) => `${Math.round(Number(e.value) / 10000).toLocaleString('ko-KR')}만`}><ChartFont color={axisColor} size={10} /></ChartLabel><Grid visible color={gridColor} /></ValueAxis>
                <ChartLegend visible horizontalAlignment="center" verticalAlignment="top" font={{ size: 11, color: axisColor }} />
                <ChartTooltip enabled customizeTooltip={(arg: { seriesName: string; argument: string; value: number }) => ({ text: `${arg.argument}\n${arg.seriesName} ${fmtKRW(arg.value)}` })} />
              </Chart>
            )}
          </div>
          <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 20px' }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--txt)', marginBottom: 12 }}>📊 항목별 추이 <span style={{ fontSize: 11, color: 'var(--txt-muted)', fontWeight: 400 }}>· 상위 8항목</span></div>
            {itemData.length === 0 ? (
              <div style={{ padding: '36px 0', textAlign: 'center', color: 'var(--txt-muted)', fontSize: 13 }}>{loading ? '불러오는 중…' : '항목 스냅샷이 없습니다.'}</div>
            ) : (
              <Chart dataSource={itemData} key={theme} redrawOnResize palette={PALETTE}>
                <CommonSeriesSettings argumentField="date" type="spline" />
                {names.map((n) => <LineSeries key={n} valueField={n} name={n} width={2} />)}
                <ArgumentAxis><ChartLabel><ChartFont color={axisColor} size={10} /></ChartLabel><Grid visible color={gridColor} /></ArgumentAxis>
                <ValueAxis><ChartLabel customizeText={(e: { value: string | number | Date }) => `${Math.round(Number(e.value) / 10000).toLocaleString('ko-KR')}만`}><ChartFont color={axisColor} size={10} /></ChartLabel><Grid visible color={gridColor} /></ValueAxis>
                <ChartLegend visible horizontalAlignment="center" verticalAlignment="bottom" font={{ size: 10, color: axisColor }} />
                <ChartTooltip enabled customizeTooltip={(arg: { seriesName: string; argument: string; value: number }) => ({ text: `${arg.argument}\n${arg.seriesName} ${fmtKRW(arg.value)}` })} />
              </Chart>
            )}
          </div>
        </>
      )}

      {view === 'grid' && (
        <>
          {/* 전체 순자산 스냅샷 */}
          <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
            <div style={{ padding: '14px 16px', borderBottom: nw.length ? '1px solid var(--border)' : 'none', fontSize: 14, fontWeight: 700, color: 'var(--txt)' }}>전체 순자산 스냅샷 <span style={{ fontSize: 11, color: 'var(--txt-muted)', fontWeight: 400 }}>· {nw.length}건</span></div>
            {nw.length > 0 && (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                  <thead><tr style={{ color: 'var(--txt-muted)', textAlign: 'right', background: 'var(--bg-surface)' }}>
                    <th style={{ ...TH, textAlign: 'left' }}>날짜</th><th style={TH}>총자산</th><th style={TH}>총부채</th><th style={TH}>순자산</th><th style={TH}>증권</th><th style={{ ...TH, width: 80 }}>관리</th>
                  </tr></thead>
                  <tbody>
                    {[...nw].reverse().map((r) => {
                      const ed = editDate === r.date
                      return (
                        <tr key={r.date} style={{ borderTop: '1px solid var(--border)', color: 'var(--txt)', textAlign: 'right' }}>
                          <td style={{ ...TD, textAlign: 'left', fontWeight: 600 }}>{r.date}</td>
                          <td style={TD}>{ed ? <input style={{ ...EDIT_IN, width: 110 }} value={editNw.total_asset} inputMode="numeric" onChange={(e) => setEditNw((v) => ({ ...v, total_asset: e.target.value }))} onKeyDown={(e) => { if (e.key === 'Enter') saveNw(r.date); if (e.key === 'Escape') setEditDate(null) }} /> : fmtKRW(r.total_asset)}</td>
                          <td style={{ ...TD, color: '#fb923c' }}>{ed ? <input style={{ ...EDIT_IN, width: 110 }} value={editNw.total_liability} inputMode="numeric" onChange={(e) => setEditNw((v) => ({ ...v, total_liability: e.target.value }))} onKeyDown={(e) => { if (e.key === 'Enter') saveNw(r.date); if (e.key === 'Escape') setEditDate(null) }} /> : fmtKRW(r.total_liability)}</td>
                          <td style={{ ...TD, fontWeight: 700, color: pnlColor(r.net_worth) }}>{ed ? <input style={{ ...EDIT_IN, width: 110 }} value={editNw.net_worth} inputMode="numeric" onChange={(e) => setEditNw((v) => ({ ...v, net_worth: e.target.value }))} onKeyDown={(e) => { if (e.key === 'Enter') saveNw(r.date); if (e.key === 'Escape') setEditDate(null) }} /> : fmtKRW(r.net_worth)}</td>
                          <td style={{ ...TD, color: 'var(--txt-muted)' }}>{fmtKRW(r.securities)}</td>
                          <td style={{ ...TD, whiteSpace: 'nowrap' }}>
                            {ed ? (<><button style={{ ...ICON_BTN, color: 'var(--success)' }} onClick={() => saveNw(r.date)}>저장</button><button style={ICON_BTN} onClick={() => setEditDate(null)}>✕</button></>)
                              : (<><button style={ICON_BTN} onClick={() => startNwEdit(r)}>✏️</button><button style={{ ...ICON_BTN, color: 'var(--error)' }} onClick={() => delNw(r.date)}>🗑️</button></>)}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* 개별 자산 스냅샷 */}
          <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
            <div style={{ padding: '14px 16px', borderBottom: items.length ? '1px solid var(--border)' : 'none', fontSize: 14, fontWeight: 700, color: 'var(--txt)' }}>개별 자산 스냅샷 <span style={{ fontSize: 11, color: 'var(--txt-muted)', fontWeight: 400 }}>· {items.length}건</span></div>
            {items.length > 0 && (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                  <thead><tr style={{ color: 'var(--txt-muted)', textAlign: 'right', background: 'var(--bg-surface)' }}>
                    <th style={{ ...TH, textAlign: 'left' }}>날짜</th><th style={{ ...TH, textAlign: 'left' }}>항목</th><th style={TH}>구분</th><th style={TH}>금액</th><th style={{ ...TH, width: 80 }}>관리</th>
                  </tr></thead>
                  <tbody>
                    {[...items].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.amount - a.amount)).map((r) => {
                      const ed = editItem?.date === r.date && editItem?.name === r.name
                      return (
                        <tr key={`${r.date}__${r.name}`} style={{ borderTop: '1px solid var(--border)', color: 'var(--txt)', textAlign: 'right' }}>
                          <td style={{ ...TD, textAlign: 'left', fontWeight: 600 }}>{r.date}</td>
                          <td style={{ ...TD, textAlign: 'left' }}>{r.name}</td>
                          <td style={TD}>{r.kind === 'liability' ? '부채' : '자산'}</td>
                          <td style={{ ...TD, fontWeight: 700, color: r.kind === 'liability' ? '#fb923c' : 'var(--txt)' }}>{ed ? <input style={EDIT_IN} value={editAmt} inputMode="numeric" onChange={(e) => setEditAmt(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') saveItem(r); if (e.key === 'Escape') setEditItem(null) }} /> : fmtKRW(r.amount)}</td>
                          <td style={{ ...TD, whiteSpace: 'nowrap' }}>
                            {ed ? (<><button style={{ ...ICON_BTN, color: 'var(--success)' }} onClick={() => saveItem(r)}>저장</button><button style={ICON_BTN} onClick={() => setEditItem(null)}>✕</button></>)
                              : (<><button style={ICON_BTN} onClick={() => { setEditItem({ date: r.date, name: r.name }); setEditAmt(String(r.amount)) }}>✏️</button><button style={{ ...ICON_BTN, color: 'var(--error)' }} onClick={() => delItem(r)}>🗑️</button></>)}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  )
}

// ── 부동산 계산기 ──────────────────────────────────────────────────────────────
type RERegion = 'seoul_reg' | 'metro' | 'other'
type RERepay = 'amort' | 'linear'

interface RECalc {
  cash: number; price: number; ltv: number; loanCap: number; rate: number; years: number
  downRate: number; midRate: number; acqRate: number; acqDiscount: number; brokerRate: number; legal: number
  interior: number; wedding: number; honeymoon: number; appliance: number; furniture: number; gift: number
  region: RERegion; firstHome: boolean; size85: boolean; repay: RERepay
}
const RE_DEFAULT: RECalc = {
  cash: 449000000, price: 1000000000, ltv: 70, loanCap: 600000000, rate: 4.5, years: 30,
  downRate: 10, midRate: 10, acqRate: 3.3, acqDiscount: 2000000, brokerRate: 0.4, legal: 3500000,
  interior: 0, wedding: 15000000, honeymoon: 15000000, appliance: 15000000, furniture: 15000000, gift: -10000000,
  region: 'metro', firstHome: false, size85: false, repay: 'amort',
}

// 지역·규제 프리셋 (2026-07 기준 참고값 — 6·27 수도권 한도 6억, 규제지역 LTV 40%).
// 규정이 바뀌면 이 표만 수정. 프리셋은 LTV·한도 필드를 채울 뿐이라 수동 수정 가능.
const RE_REGION_META: Record<RERegion, { label: string; ltv: number; firstLtv: number; cap: number; note: string }> = {
  seoul_reg: {
    label: '서울 (규제·토허제)', ltv: 40, firstLtv: 70, cap: 600000000,
    note: '규제지역 LTV 40% (생애최초 70%) · 주담대 한도 6억 · 토허구역은 2년 실거주 의무, 전세 낀 매수(갭투자) 불가',
  },
  metro: {
    label: '수도권 (비규제)', ltv: 70, firstLtv: 80, cap: 600000000,
    note: '비규제 LTV 70% (생애최초 80%) · 수도권 주담대 한도 6억 (2025-06-28 시행)',
  },
  other: {
    label: '지방', ltv: 70, firstLtv: 80, cap: 0,
    note: '비규제 LTV 70% (생애최초 80%) · 별도 총액 한도 없음 (한도 0 = 무제한)',
  },
}

// 주택 유상취득 취득세율 자동 계산 — 6억 이하 1% / 6~9억 구간 선형(가격×⅔억−3)% / 9억 초과 3%
// + 지방교육세(취득세율×0.1) + 전용 85㎡ 초과 시 농어촌특별세 0.2%p
function autoAcqRate(price: number, over85: boolean): number {
  const eok = price / 100000000
  const base = eok <= 6 ? 1 : eok >= 9 ? 3 : eok * (2 / 3) - 3
  return Math.round((base + base * 0.1 + (over85 ? 0.2 : 0)) * 100) / 100
}

interface REHistoryItem { id: number; savedAt: number; label: string; data: RECalc }

function pmt(principal: number, annualRatePct: number, years: number): number {
  const r = annualRatePct / 100 / 12
  const n = years * 12
  if (n <= 0) return 0
  if (r === 0) return principal / n
  return (principal * r) / (1 - Math.pow(1 + r, -n))
}

function RealEstateCalc() {
  // 저장본에 새 필드(region 등)가 없을 수 있어 기본값 위에 병합 (하위 호환)
  const [v, setV] = useState<RECalc>(() => ({ ...RE_DEFAULT, ...getJSON<Partial<RECalc>>(STORAGE_KEYS.realEstate, {}) }))
  const [history, setHistory] = useState<REHistoryItem[]>(() => getJSON<REHistoryItem[]>(STORAGE_KEYS.realEstateHistory, []))
  useEffect(() => { setJSON(STORAGE_KEYS.realEstate, v) }, [v])
  const set = (k: keyof RECalc) => (e: ChangeEvent<HTMLInputElement>) => {
    const n = Number(e.target.value.replace(/,/g, ''))
    setV((s) => ({ ...s, [k]: Number.isFinite(n) ? n : 0 }))
  }

  // 프리셋 적용 — 지역·생애최초 선택이 LTV/한도/취득세율/감면을 채운다 (이후 수동 수정 가능)
  const applyPreset = (region: RERegion, firstHome: boolean, size85 = v.size85) => {
    const m = RE_REGION_META[region]
    setV((s) => ({
      ...s, region, firstHome, size85,
      ltv: firstHome ? m.firstLtv : m.ltv,
      loanCap: m.cap,
      acqRate: autoAcqRate(s.price, size85),
      acqDiscount: firstHome ? 2000000 : 0,
    }))
  }

  // 이력 저장/불러오기/삭제 (최근 30건, localStorage)
  const persistHistory = (next: REHistoryItem[]) => { setHistory(next); setJSON(STORAGE_KEYS.realEstateHistory, next) }
  const saveSnapshot = () => {
    const eok = (v.price / 100000000).toFixed(1).replace(/\.0$/, '')
    const label = `${RE_REGION_META[v.region].label.split(' ')[0]} ${eok}억${v.firstHome ? ' · 생애최초' : ''} · ${v.ltv}%`
    persistHistory([{ id: Date.now(), savedAt: Date.now(), label, data: { ...v } }, ...history].slice(0, 30))
  }
  const loadSnapshot = (h: REHistoryItem) => setV({ ...RE_DEFAULT, ...h.data })
  const deleteSnapshot = (id: number) => persistHistory(history.filter((x) => x.id !== id))

  const cap = v.loanCap > 0 ? v.loanCap : Infinity                  // 한도 0 = 무제한
  const loan = Math.min(v.price * v.ltv / 100, cap)                 // 대출 최대 금액
  const ownCash = v.price - loan                                    // 주택 매매 가용 현금(자기자금)
  const down = v.price * v.downRate / 100                           // 계약금
  const mid = v.price * v.midRate / 100                             // 중도금
  const balanceCash = Math.max(0, v.price - loan - down - mid)      // 잔금(현금)
  const acqTax = Math.max(0, v.price * v.acqRate / 100 - v.acqDiscount)  // 취득세
  const broker = v.price * v.brokerRate / 100 * 1.1                 // 중개수수료(+부가세 10%)
  const extra = acqTax + broker + v.legal                          // 부대 비용
  const life = v.interior + v.wedding + v.honeymoon + v.appliance + v.furniture + v.gift  // 결혼·생활
  const needCash = ownCash + extra + life                          // 필요 현금 합계
  const balanceJisu = v.cash - needCash                            // 수지(보유현금 - 필요현금)

  // 상환 방식별 월 상환액 — 원리금균등(고정) vs 원금균등(체감)
  const months = v.years * 12
  const mr = v.rate / 100 / 12
  const monthlyAmort = pmt(loan, v.rate, v.years)
  const linearFirst = months > 0 ? loan / months + loan * mr : 0
  const linearLast = months > 0 ? (loan / months) * (1 + mr) : 0
  const interestAmort = monthlyAmort * months - loan
  const interestLinear = loan * mr * (months + 1) / 2

  const labelW = 130
  const numIn: CSSProperties = { width: 150, padding: '6px 9px', fontSize: 13, textAlign: 'right', background: 'var(--bg-surface)', color: 'var(--txt)', border: '1px solid var(--border)', borderRadius: 7, fontVariantNumeric: 'tabular-nums' }
  const row = (label: string, input: ReactNode, note?: string) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '5px 0' }}>
      <span style={{ width: labelW, fontSize: 12.5, color: 'var(--txt-muted)' }}>{label}</span>
      {input}
      {note && <span style={{ fontSize: 11, color: 'var(--txt-dim)' }}>{note}</span>}
    </div>
  )
  const out = (label: string, value: number, opt?: { strong?: boolean; color?: string; note?: string }) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 0', borderTop: '1px solid var(--border)' }}>
      <span style={{ width: labelW, fontSize: 12.5, color: 'var(--txt-muted)' }}>{label}</span>
      <span style={{ width: 150, textAlign: 'right', fontSize: opt?.strong ? 16 : 13.5, fontWeight: opt?.strong ? 800 : 600, color: opt?.color ?? 'var(--txt)', fontVariantNumeric: 'tabular-nums' }}>{fmtKRW(value)}</span>
      {opt?.note && <span style={{ fontSize: 11, color: 'var(--txt-dim)' }}>{opt.note}</span>}
    </div>
  )
  const Section = ({ title, children }: { title: string; children: ReactNode }) => (
    <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 18px' }}>
      <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--txt)', marginBottom: 8, paddingBottom: 8, borderBottom: '1px solid var(--border)' }}>{title}</div>
      {children}
    </div>
  )

  const chip = (active: boolean): CSSProperties => ({
    padding: '5px 13px', fontSize: 12, fontWeight: 700, cursor: 'pointer', borderRadius: 999,
    border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
    background: active ? 'color-mix(in srgb, var(--accent) 16%, transparent)' : 'var(--bg-surface)',
    color: active ? 'var(--accent-p)' : 'var(--txt-muted)',
  })

  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 760 }}>
      <Section title="지역 · 규제 조건 (선택하면 LTV·한도·취득세가 자동 반영)">
        <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap', padding: '4px 0 8px' }}>
          {(Object.keys(RE_REGION_META) as RERegion[]).map((r) => (
            <button key={r} style={chip(v.region === r)} onClick={() => applyPreset(r, v.firstHome)}>
              {RE_REGION_META[r].label}
            </button>
          ))}
          <span style={{ width: 1, background: 'var(--border)', margin: '0 3px' }} />
          <button style={chip(v.firstHome)} onClick={() => applyPreset(v.region, !v.firstHome)}>
            생애최초 {v.firstHome ? 'ON' : 'OFF'}
          </button>
          <button style={chip(v.size85)} onClick={() => applyPreset(v.region, v.firstHome, !v.size85)}>
            전용 85㎡ 초과 {v.size85 ? 'ON' : 'OFF'}
          </button>
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--txt-dim)', lineHeight: 1.6 }}>
          {RE_REGION_META[v.region].note}
          {v.firstHome && ' · 생애최초 취득세 감면(최대 200만원) 적용'}
        </div>
      </Section>

      <Section title="자산 · 매수 시나리오">
        {row('보유 현금', <input style={numIn} value={v.cash} inputMode="numeric" onChange={set('cash')} />)}
        {row('매수 희망가', <input style={numIn} value={v.price} inputMode="numeric" onChange={set('price')} />)}
        {row('LTV (%)', <input style={{ ...numIn, width: 80 }} value={v.ltv} inputMode="decimal" onChange={set('ltv')} />, '프리셋이 채움 · 수동 수정 가능')}
        {row('대출 상한 (원)', <input style={numIn} value={v.loanCap} inputMode="numeric" onChange={set('loanCap')} />, '0 = 무제한')}
        {out('대출 최대 금액', loan, { color: '#60a5fa', note: 'min(매수가×LTV, 상한)' })}
        {out('주택 매매 가용 현금', ownCash, { note: '매수가 − 대출 (자기자금)' })}
        {out('수지 (보유현금 − 필요현금)', balanceJisu, { strong: true, color: pnlColor(balanceJisu), note: balanceJisu >= 0 ? '여유' : '부족' })}
      </Section>

      <Section title="월 상환액">
        {row('주담대 이자율 (%)', <input style={{ ...numIn, width: 80 }} value={v.rate} inputMode="decimal" onChange={set('rate')} />, '연 이자율')}
        {row('만기 (년)', <input style={{ ...numIn, width: 80 }} value={v.years} inputMode="numeric" onChange={set('years')} />, `총 ${months}회 납부`)}
        <div style={{ display: 'flex', gap: 7, padding: '6px 0 4px' }}>
          <button style={chip(v.repay === 'amort')} onClick={() => setV((s) => ({ ...s, repay: 'amort' }))}>원리금균등 (매달 동일)</button>
          <button style={chip(v.repay === 'linear')} onClick={() => setV((s) => ({ ...s, repay: 'linear' }))}>원금균등 (점점 감소)</button>
        </div>
        {out('대출 실행 자금', loan, {})}
        {v.repay === 'amort' ? (
          <>
            {out('월 상환액 (고정)', monthlyAmort, { strong: true, color: 'var(--accent-p)' })}
            {out('총 이자', interestAmort, { note: `${v.years}년 완납 기준` })}
          </>
        ) : (
          <>
            {out('첫 달 상환액', linearFirst, { strong: true, color: 'var(--accent-p)' })}
            {out('마지막 달 상환액', linearLast, {})}
            {out('총 이자', interestLinear, { note: `${v.years}년 완납 기준 · 원리금균등 대비 ${fmtKRW(interestAmort - interestLinear)} 절약` })}
          </>
        )}
      </Section>

      <Section title="지출 시점별 금액 (부대비용)">
        {row('계약금율 (%)', <input style={{ ...numIn, width: 80 }} value={v.downRate} inputMode="decimal" onChange={set('downRate')} />)}
        {row('중도금율 (%)', <input style={{ ...numIn, width: 80 }} value={v.midRate} inputMode="decimal" onChange={set('midRate')} />, '협의 · 생략 가능')}
        {row('취득세율 (%)', (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <input style={{ ...numIn, width: 80 }} value={v.acqRate} inputMode="decimal" onChange={set('acqRate')} />
            <button onClick={() => setV((s) => ({ ...s, acqRate: autoAcqRate(s.price, s.size85) }))}
              title="매수가·전용면적 기준 자동 계산 (지방교육세·농특세 포함)"
              style={{ padding: '4px 10px', fontSize: 11, fontWeight: 700, cursor: 'pointer', borderRadius: 6, background: 'var(--bg-surface)', color: 'var(--txt-muted)', border: '1px solid var(--border)' }}>
              자동
            </button>
          </span>
        ), `자동값 ${autoAcqRate(v.price, v.size85)}% (교육세 포함)`)}
        {row('취득세 감면 (원)', <input style={numIn} value={v.acqDiscount} inputMode="numeric" onChange={set('acqDiscount')} />, '생애최초 최대 200만')}
        {row('중개수수료율 (%)', <input style={{ ...numIn, width: 80 }} value={v.brokerRate} inputMode="decimal" onChange={set('brokerRate')} />, '+ 부가세 10%')}
        {row('법무사/기타 (원)', <input style={numIn} value={v.legal} inputMode="numeric" onChange={set('legal')} />, '채권할인·등기')}
        {out('① 계약금', down, {})}
        {out('② 중도금', mid, { note: '선택' })}
        {out('③ 잔금(대출 실행)', loan, {})}
        {out('③ 잔금(현금 납부)', balanceCash, {})}
        {out('③ 취득세', acqTax, {})}
        {out('③ 중개수수료', broker, {})}
        {out('③ 법무사/기타', v.legal, {})}
      </Section>

      <Section title="필요 현금 합계 (결혼·생활 포함)">
        {out('주택 마련 비용', ownCash, { note: '자기자금' })}
        {out('부대 비용', extra, { note: '취득세+중개+법무사' })}
        {row('인테리어', <input style={numIn} value={v.interior} inputMode="numeric" onChange={set('interior')} />)}
        {row('결혼식', <input style={numIn} value={v.wedding} inputMode="numeric" onChange={set('wedding')} />)}
        {row('신혼여행', <input style={numIn} value={v.honeymoon} inputMode="numeric" onChange={set('honeymoon')} />)}
        {row('가전', <input style={numIn} value={v.appliance} inputMode="numeric" onChange={set('appliance')} />)}
        {row('가구', <input style={numIn} value={v.furniture} inputMode="numeric" onChange={set('furniture')} />)}
        {row('축의금(수입)', <input style={numIn} value={v.gift} inputMode="numeric" onChange={set('gift')} />, '마이너스로 입력')}
        {out('필요 현금 합계', needCash, { strong: true, color: '#f59e0b' })}
      </Section>

      <Section title="저장 · 이력">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '2px 0 10px' }}>
          <button onClick={saveSnapshot}
            style={{ padding: '7px 18px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', borderRadius: 8, border: '1px solid transparent', background: 'linear-gradient(135deg, var(--accent), var(--accent-p))', color: '#fff' }}>
            💾 현재 계산 저장
          </button>
          <span style={{ fontSize: 11, color: 'var(--txt-dim)' }}>최근 30건 보관 · 항목 클릭 시 불러오기</span>
        </div>
        {history.length === 0 ? (
          <div style={{ fontSize: 12, color: 'var(--txt-muted)', padding: '4px 0' }}>저장된 계산이 없습니다.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {history.map((h) => (
              <div key={h.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button onClick={() => loadSnapshot(h)} title="클릭해 불러오기"
                  style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 10, padding: '7px 12px', borderRadius: 8, minWidth: 0,
                    background: 'var(--bg-surface)', border: '1px solid var(--border)', cursor: 'pointer', textAlign: 'left' }}>
                  <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, fontWeight: 700, color: 'var(--txt)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{h.label}</span>
                  <span style={{ fontSize: 11, color: 'var(--txt-dim)', fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
                    {new Date(h.savedAt).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                  </span>
                </button>
                <button onClick={() => deleteSnapshot(h.id)} aria-label="삭제" title="삭제"
                  style={{ width: 28, height: 28, borderRadius: 7, background: 'var(--bg-surface)', border: '1px solid var(--border)', color: 'var(--txt-dim)', cursor: 'pointer', fontSize: 12, flexShrink: 0 }}>
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
      </Section>

      <div style={{ fontSize: 11, color: 'var(--txt-dim)' }}>
        입력값은 자동 저장됩니다. LTV·한도·취득세는 2026-07 기준 참고값이며 규정·상품·소득(DSR)에 따라 달라질 수 있습니다.
      </div>
    </section>
  )
}
