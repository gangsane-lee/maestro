import PortfolioTab from '../components/PortfolioTab'

// 주식 현황 — 비밀번호 잠금 없이 바로 표시.
// (onLock을 넘기지 않으므로 상단 LOCK 버튼도 표시되지 않는다.)
export default function Portfolio() {
  return (
    <div>
      <div className="page-title">주식 현황</div>
      <PortfolioTab />
    </div>
  )
}
