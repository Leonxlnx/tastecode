import babel from '@rolldown/plugin-babel'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { PRODUCT_NAME } from './src/product'

/** The TasteCode server the interface reaches (as in apps/web): its origin goes into the CSP. */
const harnessServerUrl = process.env['VITE_HARNESS_SERVER_URL'] ?? 'ws://127.0.0.1:4311'
/** The classic renderer keeps 5183; this one has its own port so both can be served. */
const DEV_PORT = 5184

/** Fills the server's origins into index.html's Content-Security-Policy. */
const contentSecurityPolicy: Plugin = {
  name: 'harness-content-security-policy',
  transformIndexHtml(html) {
    const serverUrl = new URL(harnessServerUrl)
    const httpOrigin = `${serverUrl.protocol === 'wss:' ? 'https:' : 'http:'}//${serverUrl.host}`
    return html
      .replaceAll('__HARNESS_SERVER_ORIGIN__', serverUrl.origin)
      .replaceAll('__HARNESS_SERVER_HTTP_ORIGIN__', httpOrigin)
  },
}

/** Puts the product's name (src/product.ts, its one place) in index.html's title. */
const productName: Plugin = {
  name: 'product-name',
  transformIndexHtml: (html) => html.replaceAll('__PRODUCT_NAME__', PRODUCT_NAME),
}

export default defineConfig({
  // The desktop app loads the build from disk, so asset paths must be relative.
  base: './',
  // React Compiler memoizes components and hooks at build time, so re-renders stay cheap
  // without hand-written useMemo/useCallback.
  plugins: [
    contentSecurityPolicy,
    productName,
    react(),
    babel({ presets: [reactCompilerPreset()] }),
  ],
  server: {
    // IPv4 explicitly: Vite's default `localhost` resolves to ::1 first on Windows, while
    // Electron and the server use 127.0.0.1, and the window opens blank.
    host: '127.0.0.1',
    port: DEV_PORT,
    strictPort: true,
  },
  build: {
    // The only runtime is Electron's current Chromium: ship modern code, no down-levelling.
    target: 'esnext',
    modulePreload: { polyfill: false },
    reportCompressedSize: false,
    // The CSP has no data: fonts, so a font is never inlined; other assets keep the default.
    assetsInlineLimit: (filePath) =>
      /\.(?:woff2?|ttf|otf|eot)(?:[?#].*)?$/i.test(filePath) ? false : undefined,
  },
})
