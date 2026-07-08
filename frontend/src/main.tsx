import config from 'devextreme/core/config'
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { applyDxTheme } from './lib/dxTheme'

config({ licenseKey: import.meta.env.VITE_DEVEXTREME_LICENSE as string })

// 저장된 앱 테마에 맞춰 DevExtreme 위젯 테마 초기화 (App의 STORAGE_KEYS.theme='app_theme')
applyDxTheme(localStorage.getItem('app_theme') === 'light' ? 'light' : 'dark')

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
