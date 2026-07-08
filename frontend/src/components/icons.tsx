import type { CSSProperties } from 'react'

// 공용 SVG 아이콘 세트 — 이모지(☰ 🔄 🔔 🌙 📅 ⚡) 대체.
// 24 viewBox · 1.8px 스트로크 · round cap/join · currentColor 통일이라
// 버튼의 color 토큰(다크/라이트)을 그대로 따라간다. 외부 아이콘 라이브러리 금지 규칙 준수.

interface IconProps {
  size?: number
  strokeWidth?: number
  style?: CSSProperties
}

function Svg({ size = 18, strokeWidth = 1.8, style, children }: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"
      style={{ flexShrink: 0, ...style }} aria-hidden
    >
      {children}
    </svg>
  )
}

export function MenuIcon(p: IconProps) {
  return <Svg {...p}><path d="M4 7h16M4 12h16M4 17h10" /></Svg>
}

export function RefreshIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M20.5 12a8.5 8.5 0 1 1-2.6-6.1" />
      <path d="M20.5 3.5v4h-4" />
    </Svg>
  )
}

export function BellIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M18 9.5a6 6 0 1 0-12 0c0 5-2 6-2 6h16s-2-1-2-6" />
      <path d="M10 19a2.2 2.2 0 0 0 4 0" />
    </Svg>
  )
}

export function MoonIcon(p: IconProps) {
  return <Svg {...p}><path d="M20 13.5A8 8 0 0 1 10.5 4 7 7 0 1 0 20 13.5Z" /></Svg>
}

export function SunIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <circle cx="12" cy="12" r="4.2" />
      <path d="M12 2.5v2.3M12 19.2v2.3M2.5 12h2.3M19.2 12h2.3M5 5l1.6 1.6M17.4 17.4 19 19M5 19l1.6-1.6M17.4 6.6 19 5" />
    </Svg>
  )
}

export function CalendarIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <rect x="4" y="5.5" width="16" height="15" rx="2.5" />
      <path d="M4 10h16M8.5 3.5v3.5M15.5 3.5v3.5" />
    </Svg>
  )
}

// 로고 마크 — 라운드 사각 배지 안 볼트, 브랜드 그라디언트(블루→바이올렛).
// 텍스트 로고와 짝을 이루는 유일한 채색 아이콘(나머지는 전부 스트로크·currentColor).
export function LogoMark({ size = 22, style }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0, ...style }} aria-hidden>
      <defs>
        <linearGradient id="mstro-logo-g" x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#60a5fa" />
          <stop offset="1" stopColor="#a78bfa" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="20" height="20" rx="6" fill="url(#mstro-logo-g)" opacity="0.16" />
      <rect x="2" y="2" width="20" height="20" rx="6" stroke="url(#mstro-logo-g)" strokeWidth="1.4" />
      <path d="M13.2 5.5 8.5 13h3.4l-1.1 5.5 4.7-7.5h-3.4l1.1-5.5Z" fill="url(#mstro-logo-g)" />
    </svg>
  )
}
