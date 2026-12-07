import babel from '@rolldown/plugin-babel'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  // The desktop app loads the build from disk, so asset paths must be relative.
  base: './',
  // React Compiler memoizes components and hooks at build time, so re-renders stay cheap
  // without hand-written useMemo/useCallback.
  plugins: [react(), babel({ presets: [reactCompilerPreset()] })],
  build: {
    // The only runtime is Electron's current Chromium: ship modern code, no down-levelling.
    target: 'esnext',
    modulePreload: { polyfill: false },
    reportCompressedSize: false,
  },
})
