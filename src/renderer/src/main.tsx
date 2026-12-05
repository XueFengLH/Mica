import React from 'react'
import ReactDOM from 'react-dom/client'
import 'dockview-react/dist/styles/dockview.css'
import { initMicaApi } from './api/micaApi'
import App from './App'
import './index.css'

initMicaApi()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
