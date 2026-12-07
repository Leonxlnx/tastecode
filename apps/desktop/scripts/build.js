/** Production build: minified process bundles plus the built interface copied in beside them. */
import { build } from 'esbuild'
import { cpSync, existsSync, rmSync } from 'node:fs'
import path from 'node:path'
import { options, outdir, root } from './esbuild-options.js'
import { buildNative } from './native.js'

rmSync(outdir, { recursive: true, force: true })
await build({ ...options, minify: true })
buildNative()

const renderer = path.join(root, '../web/dist')
if (!existsSync(renderer)) {
  console.error('apps/web/dist is missing. Run `pnpm build` from the repository root.')
  process.exit(1)
}
cpSync(renderer, path.join(outdir, 'renderer'), { recursive: true })
// Yolren's picture, for the window and its notifications on Windows and Linux.
cpSync(path.join(root, '../web/src/assets/logo.png'), path.join(outdir, 'icon.png'))
