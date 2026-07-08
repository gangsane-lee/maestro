// 로컬 날짜 키 — 여러 페이지에서 쓰던 중복 정의를 단일화.
// (UTC가 아닌 사용자 로컬 기준 YYYY-MM-DD)

export const localDate = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
