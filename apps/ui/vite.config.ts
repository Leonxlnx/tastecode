/// <reference types="vitest/config" />
import babel from '@rolldown/plugin-babel'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import { defaultClientConditions, defineConfig, type Plugin } from 'vite'
// From the source: the config loads before anything is built.
import { PRODUCT_NAME } from '../../packages/contracts/src/product'

/** The TasteCode server the interface reaches: its origin goes into the CSP. */
const harnessServerUrl = process.env['VITE_HARNESS_SERVER_URL'] ?? 'ws://127.0.0.1:4311'
/** `pnpm dev` names the port (tools/scripts/dev-stack.js). */
const devPort = Number(process.env['HARNESS_UI_PORT'] ?? 5184)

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

/**
 * The dev server reads the sources of `@harness/contracts`, like the server of `pnpm dev`: if
 * one of them read the last build, a changed message would fit only the other's schema. Builds
 * read `dist`, and the tests bring their own conditions (tools/vitest/package-tests.js).
 */
const contractSources: Plugin = {
  name: 'harness-contract-sources',
  apply: (_config, { command }) => command === 'serve' && !process.env['VITEST'],
  config: () => ({ resolve: { conditions: ['@harness/source', ...defaultClientConditions] } }),
}

export default defineConfig({
  base: './',
  plugins: [
    contractSources,
    contentSecurityPolicy,
    productName,
    react(),
    babel({ presets: [reactCompilerPreset()] }),
  ],
  server: {
    // IPv4 explicitly: Vite's default `localhost` resolves to ::1 first on Windows, while
    // Electron and the server use 127.0.0.1, and the window opens blank.
    host: '127.0.0.1',
    port: devPort,
    strictPort: true,
  },
  build: {
    target: 'esnext',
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
