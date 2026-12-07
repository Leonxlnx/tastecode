/**
 * One bundled file per Electron process (main, preload, host). The loader opens and parses a
 * single script before the first window instead of walking a module graph. CommonJS because
 * Electron's CJS loader starts faster than its ESM loader, and the sandboxed preload needs it.
 * electron is provided at runtime; node-pty and mac-glass are native, so all three stay external.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
export const outdir = path.join(root, 'dist')

/** @type {import('esbuild').BuildOptions} */
export const options = {
  absWorkingDir: root,
  entryPoints: {
    main: 'src/main/index.ts',
    preload: 'src/preload/index.ts',
    host: 'src/host/index.ts',
  },
  outdir,
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron', 'node-pty', '@yolren/mac-glass'],
  sourcemap: true,
  logLevel: 'warning',
}
