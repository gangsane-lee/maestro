// 에이전트 도메인 카테고리 라벨·색 — 단일 소스.
// (이전엔 AgentStatusBoard.DOMAIN 과 Widgets.DOMAIN_LABEL 에 중복 정의되어 general 색이 불일치했음)

export interface DomainMeta {
  ko: string
  color: string
}

export const DOMAIN_META: Record<string, DomainMeta> = {
  general: { ko: '일반', color: '#94a3b8' },
  dev: { ko: '코딩', color: '#60a5fa' },
  invest: { ko: '주식', color: '#a78bfa' },
  wealth: { ko: '자산관리', color: '#34d399' },
}

export const DOMAIN_ORDER = ['general', 'dev', 'invest', 'wealth']
