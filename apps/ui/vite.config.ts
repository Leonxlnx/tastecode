/// <reference types="vitest/config" />
import babel from '@rolldown/plugin-babel'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { PRODUCT_NAME } from './src/product'

/** The TasteCode server the interface reaches: its origin goes into the CSP. */
const harnessServerUrl = process.env['VITE_HARNESS_SERVER_URL'] ?? 'ws://127.0.0.1:4311'
/** Not the classic client's old 5183, so a tab still open on that port is no accepted origin. */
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

/** Asks for the letters of what stands over New chat's box (features/home/HomeFace.tsx) with the page itself,
    before any script runs, so they are there when the page is. */
const startFont: Plugin = {
  name: 'start-font',
  transformIndexHtml(_html, { bundle }) {
    const file = Object.keys(bundle ?? {}).find((name) => name.includes('mona-sans-latin-wdth'))
    if (!file) return []
    const attrs = { rel: 'preload', as: 'font', type: 'font/woff2', crossorigin: true }
    return [{ tag: 'link', attrs: { ...attrs, href: `./${file}` }, injectTo: 'head' }]
  },
}

export default defineConfig({
  base: './',
  plugins: [
    contentSecurityPolicy,
    productName,
    startFont,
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
    target: 'esnext',
    // With no browser named, the style sheets are made smaller in ways no browser takes yet: what an
    // animation follows (`animation-timeline`) went into the short form of `animation`, the whole line
    // was dropped, and every soft edge of what scrolls was hard. Firefox is named for that rule: with
    // Chrome alone it is still joined.
    cssTarget: ['chrome150', 'firefox150'],
    modulePreload: { polyfill: false },
    reportCompressedSize: false,
    // The CSP has no data: fonts, so a font is never inlined; other assets keep the default.
    assetsInlineLimit: (filePath) =>
      /\.(?:woff2?|ttf|otf|eot)(?:[?#].*)?$/i.test(filePath) ? false : undefined,
  },
  test: {
    setupFiles: ['./src/test-setup.ts'],
  },
})
