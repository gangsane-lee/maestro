// 국장/미장 세션 시간표 (KST 기준) — 헤더 시계 호버 팝오버와 증권 탭 장 상태 바가 공유.
// minute-of-day 구간 판정. 미장은 EDT(하절기) 기준 4세션(24시간 커버).

export interface Session { label: string; start: number; end: number } // 분 단위(자정 기준)

export const KR_SESSIONS: Session[] = [
  { label: '프리장(NXT)', start: 8 * 60, end: 9 * 60 },              // 08:00~09:00 (NXT 프리마켓)
  { label: '정규장', start: 9 * 60, end: 15 * 60 + 30 },
  { label: '애프터(NXT)', start: 15 * 60 + 40, end: 20 * 60 },
]

// 데이마켓(주간거래, Blue Ocean ATS) 09~17 → 프리마켓 17~22:30 → 정규장 22:30~익일05 → 애프터 05~09
export const US_SESSIONS: Session[] = [
  { label: '데이마켓', start: 9 * 60, end: 17 * 60 },
  { label: '프리마켓', start: 17 * 60, end: 22 * 60 + 30 },
  { label: '정규장', start: 22 * 60 + 30, end: 24 * 60 + 5 * 60 },
  { label: '애프터마켓', start: 5 * 60, end: 9 * 60 },
]

export function hhmm(mins: number): string {
  const m = ((mins % (24 * 60)) + 24 * 60) % (24 * 60)
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

// 자정을 넘기는 종료 시각에 "익일" 접두어 부착
export function endLabel(mins: number): string {
  return mins >= 24 * 60 ? `익일 ${hhmm(mins)}` : hhmm(mins)
}

export function currentSession(market: 'KR' | 'US', sessions: Session[], now: Date): string {
  const nowMin = now.getHours() * 60 + now.getMinutes()
  let label = '장 마감'
  for (const s of sessions) {
    // 자정 넘김 구간(end>1440)은 nowMin+1440도 함께 검사
    if ((nowMin >= s.start && nowMin < s.end) || (nowMin + 1440 >= s.start && nowMin + 1440 < s.end)) {
      label = s.label
      break
    }
  }
  if (label === '장 마감') return label
  // 주말/휴장 보정 — 해당 세션의 '거래일' 요일로 판정.
  // KR: 거래일 = 당일(KST). US: 09:00 이전(정규장 새벽·애프터마켓)은 전날 EDT 세션의 연장,
  // 09:00 이후(데이마켓·프리·정규 시작)는 당일 EDT 세션. 0=일 … 6=토.
  const dow = now.getDay()
  const tradingDow = market === 'US' && nowMin < 9 * 60 ? (dow + 6) % 7 : dow
  const isWeekday = tradingDow >= 1 && tradingDow <= 5
  return isWeekday ? label : '휴장'
}

// 헤더 표시용 — 세션 라벨 → 상태 텍스트·색·라이브 여부
export function sessionStatus(market: 'KR' | 'US', now: Date): { t: string; c: string; live: boolean } {
  const sessions = market === 'KR' ? KR_SESSIONS : US_SESSIONS
  const cur = currentSession(market, sessions, now)
  if (cur === '장 마감' || cur === '휴장') return { t: cur, c: 'var(--txt-dim)', live: false }
  const c = cur === '정규장' ? '#22c55e'
    : cur === '데이마켓' || cur === '애프터마켓' ? '#60a5fa'
    : '#fbbf24' // 프리마켓 · NXT 프리/애프터
  return { t: cur, c, live: true }
}
