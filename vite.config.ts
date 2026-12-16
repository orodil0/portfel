import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ')
const BUILD = `${(process.env.GITHUB_SHA ?? 'lokalna').slice(0, 7)} · ${stamp} UTC`
/** version.json obok aplikacji – otwarta karta porównuje go ze swoją wersją i proponuje przeładowanie. */
const versionFile = { name: 'version-file', generateBundle(this: any) { this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build: BUILD }) }) } }

export default defineConfig({
  define: { __BUILD__: JSON.stringify(process.env.VITEST ? 'dev' : BUILD) },
  base: process.env.BASE_PATH ?? '/',
  plugins: [react(), versionFile, VitePWA({
    registerType: 'autoUpdate',
    includeAssets: ['icon.svg', 'icon-192.png', 'icon-512.png'],
    manifest: {
      name: 'Portfel – agregator i podatek', short_name: 'Portfel', lang: 'pl', display: 'standalone',
      background_color: '#f6f6f4', theme_color: '#257de0', start_url: '.',
      icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' }, { src: 'icon-512.png', sizes: '512x512', type: 'image/png' }, { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml' }],
    },
    workbox: { globPatterns: ['**/*.{js,css,html,svg,png,mjs}'], maximumFileSizeToCacheInBytes: 5_000_000 },
  })],
  test: { environment: 'node' },
} as any)
