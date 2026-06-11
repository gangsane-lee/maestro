import config from 'devextreme/core/config'
import 'devextreme/dist/css/dx.fluent.blue.dark.compact.css'
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'

config({ licenseKey: import.meta.env.VITE_DEVEXTREME_LICENSE as string })

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
