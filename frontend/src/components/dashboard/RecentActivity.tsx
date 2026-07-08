import Chart, { Series, Tooltip } from 'devextreme-react/chart'
import DataGrid, { Column, Paging } from 'devextreme-react/data-grid'
import { useNavigate } from 'react-router-dom'
import { MissionSummary, Stats } from '../../api/client'
import SourceBadge from '../SourceBadge'

// 대시보드 하단 '최근 7일 비용 차트 + 최근 미션 그리드'.
// 대시보드(랜딩·non-lazy)에서 devextreme viz/grid를 쓰는 유일한 구간이라 lazy로
// 분리 — 초기 번들이 vendor-dx-viz/grid 청크를 첫 페인트 전에 받지 않게 한다.

function formatDate(ts: number) {
  return new Date(ts * 1000).toLocaleString('ko-KR', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  })
}

function formatCost(c: number) {
  return `$${c.toFixed(4)}`
}

export default function RecentActivity({ stats, missions }: {
  stats: Stats | null
  missions: MissionSummary[]
}) {
  const navigate = useNavigate()
  return (
    <>
      {/* 최근 7일 비용 차트 */}
      <div className="section-card">
        <h3>최근 7일 일별 비용 (USD)</h3>
        <Chart dataSource={stats?.daily ?? []} height={200}>
          <Series valueField="total_cost" argumentField="date" type="bar" color="#3182ce" name="비용" />
          <Tooltip enabled />
        </Chart>
      </div>

      {/* 최근 미션 목록 — source 배지 + 바로 재실행 */}
      <div className="section-card">
        <h3>최근 미션</h3>
        <DataGrid
          dataSource={missions.slice(0, 10)}
          showBorders={false}
          rowAlternationEnabled
          onRowClick={(e) => navigate(`/history?id=${e.data.id}`)}
          hoverStateEnabled
        >
          <Column dataField="started_at" caption="시간" width={140}
            calculateCellValue={(r: MissionSummary) => formatDate(r.started_at)} />
          <Column dataField="mission" caption="임무" />
          <Column dataField="source" caption="경로" width={100} alignment="center"
            cellRender={({ data }: { data: MissionSummary }) => <SourceBadge source={data.source} />} />
          <Column dataField="success" caption="결과" width={64} alignment="center"
            cellRender={({ value }: { value: boolean }) => (
              <span>{value ? '✅' : '❌'}</span>
            )} />
          <Column dataField="total_cost" caption="비용" width={90}
            calculateCellValue={(r: MissionSummary) => formatCost(r.total_cost)} />
          <Column caption="" width={92} alignment="center"
            cellRender={({ data }: { data: MissionSummary }) => (
              <button
                className="dash-rerun"
                onClick={(e) => {
                  e.stopPropagation()
                  navigate('/mission', { state: { prefill: data.mission } })
                }}
              >↻ 재실행</button>
            )} />
          <Paging enabled={false} />
        </DataGrid>
      </div>
    </>
  )
}
