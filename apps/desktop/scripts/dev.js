/**
 * Watches main, preload and host and relaunches Electron against the Vite dev server after
 * each rebuild. Interface changes hot-reload through Vite without a relaunch.
 */
import { spawn } from 'node:child_process'
import { cpSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import electron from 'electron'
import { context } from 'esbuild'
import { options, outdir, root } from './esbuild-options.js'
import { buildNative } from './native.js'

const url = process.env.YOLREN_DEV_URL ?? 'http://localhost:5199'
let app = null
let relaunching = false

function start() {
  app = spawn(electron, ['.'], { stdio: 'inherit', env: { ...process.env, YOLREN_DEV_URL: url } })
  app.on('exit', (code) => {
    app = null
    if (relaunching) {
      relaunching = false
      start()
    } else {
      process.exit(code ?? 0)
    }
  })
}

function relaunch() {
  if (!app) return start()
  relaunching = true
  app.kill()
}

async function waitForServer() {
  for (let attempt = 0; attempt < 150; attempt++) {
    try {
      if ((await fetch(url)).ok) return
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`The Vite dev server did not start at ${url}`)
}

const ctx = await context({
  ...options,
  plugins: [
    {
      name: 'relaunch-electron',
      setup(build) {
        build.onEnd((result) => {
          if (result.errors.length === 0) relaunch()
        })
      },
    },
  ],
})

buildNative()
// Yolren's picture, for the window and its notifications on Windows and Linux.
mkdirSync(outdir, { recursive: true })
cpSync(path.join(root, '../web/src/assets/logo.png'), path.join(outdir, 'icon.png'))
await waitForServer()
await ctx.watch()

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    relaunching = false
    app?.kill()
    void ctx.dispose().then(() => process.exit(0))
  })
}
