/**
 * The interface's host process (src/host) as one CommonJS file, dist/host.cjs, started by
 * main as an Electron utility process. CommonJS because its simulator helper finds itself
 * through __dirname; node-pty is native and electron is the runtime, so both stay external.
 * Workspace packages (@harness/proc) are bundled in.
 *
 * Node, not a shell script: Windows and macOS both run this.
 */
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))

await build({
  entryPoints: [path.join(here, '../src/host/index.ts')],
  outfile: path.join(here, '../dist/host.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron', 'node-pty'],
  minifySyntax: true,
  minifyWhitespace: true,
  sourcemap: true,
  logLevel: 'warning',
})
