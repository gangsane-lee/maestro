import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 3000,
    proxy: {
      // WS는 프록시 안 탐 — client.ts connectMissionWs가 dev에서 :8000으로 직접 연결
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    // 벤더 분리 — devextreme(거대)·react 코어를 별도 청크로 고정해
    // 앱 코드만 바뀌는 배포에서 재다운로드 없이 브라우저 캐시를 재사용한다
    // (기존엔 4MB 단일 청크라 한 줄만 바뀌어도 전체 재다운로드 + 파싱).
    // devextreme은 3분할: 초기 로드는 base(Drawer/List 등)만 필요하고,
    // viz(차트)·grid(DataGrid)는 lazy 페이지에서만 쓰여 첫 페인트에서 제외한다.
    chunkSizeWarningLimit: 3200,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          const nid = id.replace(/\\/g, '/')
          if (nid.includes('node_modules/devextreme')) {
            // common/(m_)charts는 viz 내부에서만 쓰이는 차트 공용 모듈 — base에 두면
            // base↔viz 순환 청크가 생겨 초기 로드가 viz까지 끌고 간다
            if (nid.includes('/viz/') || nid.includes('common/charts') || nid.includes('common/m_charts')
              || (nid.includes('devextreme-react') && /\/(chart|pie-chart|gauge|sparkline)/.test(nid))) return 'vendor-dx-viz'
            if (nid.includes('/grids/') || nid.includes('data_grid') || nid.includes('data-grid') || nid.includes('grid_core')) return 'vendor-dx-grid'
            return 'vendor-dx'
          }
          if (/node_modules\/(react|react-dom|react-router|react-router-dom|scheduler)\//.test(nid)) return 'vendor-react'
          return undefined
        },
      },
    },
  },
})
