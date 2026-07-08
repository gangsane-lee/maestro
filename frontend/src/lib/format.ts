// 통화·손익·퍼센트 포맷 — 여러 페이지에서 쓰던 중복 정의를 단일화.

export const fmtKRW = (n: number): string => `₩${Math.round(n).toLocaleString('ko-KR')}`

// 손익·등락 색(한국식 단일 소스): 양수=수익·상승 빨강 / 음수=손실·하락 파랑 / 0 중립.
// 색 값은 tokens.css의 --pnl-up/--pnl-down(테마별)에서 단일 관리.
export const pnlColor = (n: number): string => (n > 0 ? 'var(--pnl-up)' : n < 0 ? 'var(--pnl-down)' : 'var(--txt-muted)')

export const fmtPct = (n: number): string => `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`
