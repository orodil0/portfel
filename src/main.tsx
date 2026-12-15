import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import App from './App'
import { reloadForNewVersion } from './reload'
import './styles.css'

// Nowa wersja aplikacji: service worker podmienia pliki, a otwarta karta przeładowuje się sama (autoUpdate).
registerSW({ immediate: true })

window.addEventListener('vite:preloadError', e => { if (reloadForNewVersion()) e.preventDefault() })

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
