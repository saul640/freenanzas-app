import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
const enablePwa = process.env.VITE_DISABLE_PWA !== 'true'

export default defineConfig(({ command }) => ({
  publicDir: command === 'build' ? false : 'public',
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/node_modules\/(react|react-dom|scheduler|react-router|react-router-dom)\//.test(id)) return 'react'
          if (/node_modules\/(re2js|@firebase\/webchannel-wrapper)\//.test(id)) return 'firestore-transport'
        },
      },
    },
  },
  plugins: [
      react(),
      enablePwa && VitePWA({
        registerType: 'autoUpdate',
        injectRegister: 'auto',
        manifest: {
          name: 'Freenanzas',
          short_name: 'Freenanzas',
          lang: 'es-DO',
          description: 'Registra tus movimientos, organiza presupuestos y planifica tus pagos en pesos o dólares.',
          theme_color: '#0df259',
          background_color: '#f5f8f6',
          display: 'standalone',
          orientation: 'portrait',
          icons: [
            {
              src: '/logo-192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/logo-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any maskable',
            },
          ],
        },
        workbox: {
          // Cache the app and fonts. PDF libraries are only needed after a
          // complete server read and are fetched on demand, never personal files.
          globPatterns: ['**/*.{js,css,html,woff2}'],
          globIgnores: ['**/node_modules/**', '**/jspdf*.js', '**/index.es-*.js', '**/purify*.js', '**/html2canvas*.js'],
          // Public files are copied after Vite. Keep only the small login
          // artwork and favicons here, each versioned by its actual bytes.
          additionalManifestEntries: ['piggy-bank.png','favicon-16.png','favicon-32.png'].map(url => ({
            url, revision: createHash('sha256').update(readFileSync(new URL('./public/' + url, import.meta.url))).digest('hex'),
          })),
          cleanupOutdatedCaches: true,
          clientsClaim: true,
          skipWaiting: true,
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [/^\/__(?:\/|$)/, /^\/guia(?:\/|$)/, /^\/(?:manual_usuario_app|GUIA_USUARIO)\.(?:html|pdf)$/, /^\/mcp(?:\/|$)/, /^\/mcp-ui(?:\/|$)/, /^\/oauth(?:\/|$)/, /^\/\.well-known(?:\/|$)/, /^\/accounting-compatibility\.json$/],
          maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        },
      }),
    ].filter(Boolean),
}))
