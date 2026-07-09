export const STORAGE_KEYS = {
  theme: 'app_theme',
  brightness: 'app_brightness',
  promptHistory: 'mc_history',
  disabledAgents: 'disabled_agents',
  templates: 'mc_templates',
  lastMissionSettings: 'mc_last_settings',
  realEstate: 'real_estate_calc',
  realEstateHistory: 'real_estate_calc_history',  // 부동산 계산기 저장 이력 (최근 30건)
  assetCardOrder: 'asset_card_order',
  wlFavs: 'maestro_wl_favs',        // 관심종목 즐겨찾기 섹터 (PortfolioTab과 공유)
} as const

export type StorageKey = (typeof STORAGE_KEYS)[keyof typeof STORAGE_KEYS]

export function getJSON<T>(key: StorageKey, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return fallback
    const parsed = JSON.parse(raw) as T
    return parsed ?? fallback
  } catch {
    return fallback
  }
}

export function setJSON<T>(key: StorageKey, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch (err) {
    console.warn('[storage] setJSON failed', key, err)
  }
}

export function getString(key: StorageKey, fallback = ''): string {
  return localStorage.getItem(key) ?? fallback
}

export function setString(key: StorageKey, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch (err) {
    console.warn('[storage] setString failed', key, err)
  }
}

export function remove(key: StorageKey): void {
  localStorage.removeItem(key)
}

export interface MissionTemplate {
  id: string
  label: string
  prompt: string
  createdAt: number
}

export function loadTemplates(): MissionTemplate[] {
  return getJSON<MissionTemplate[]>(STORAGE_KEYS.templates, [])
}

export function saveTemplates(list: MissionTemplate[]): void {
  setJSON(STORAGE_KEYS.templates, list)
}
